import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { textResult } from "openclaw/plugin-sdk/tool-results";
import { downloadDriveBinary, uploadDriveBinary } from "./google-file-transfer.js";
import {
  externalJsonResult,
  optionalToolString,
  requiredToolString,
  searchApproval,
  toolRecord,
} from "./tool-utils.js";
import { driveApiJson } from "./workspace-api.js";
import {
  getWorkspaceCredential,
  getWorkspaceConnection,
  resolveWorkspaceCredential,
} from "./workspace-oauth.js";
import { getWorkspaceActionPolicies } from "./workspace-policy.js";

const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";
const DRIVE_FILE_FIELDS = [
  "id",
  "name",
  "mimeType",
  "parents",
  "createdTime",
  "modifiedTime",
  "size",
  "trashed",
  "shared",
  "ownedByMe",
  "webViewLink",
].join(",");

const DRIVE_ACTION_LABELS = {
  accessFiles: "file access",
  viewSharing: "viewing file sharing",
  createPrivateFiles: "creating private files",
  createSharedFiles: "creating files in shared locations",
  updatePrivateFiles: "updating private files",
  updateSharedFiles: "updating shared files",
  trashFiles: "moving files to or from trash",
  manageSharing: "managing file sharing",
  deleteFiles: "permanently deleting files",
} as const;

function driveStringLiteral(value: string): string {
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

function driveSearch(params: Record<string, unknown>) {
  const query = optionalToolString(params.query, "query", 2000);
  const folderId = optionalToolString(params.folderId, "folderId", 256);
  return {
    q: [folderId && driveStringLiteral(folderId) + " in parents", query && "(" + query + ")"]
      .filter(Boolean)
      .join(" and "),
    pageSize:
      typeof params.pageSize === "number"
        ? Math.max(1, Math.min(100, Math.trunc(params.pageSize)))
        : 50,
  };
}

async function connectedDriveCredential(api: OpenClawPluginApi) {
  const credential = await resolveWorkspaceCredential(api, "drive");
  if (!credential.scopes.includes(DRIVE_SCOPE)) {
    throw new Error(
      "Google Drive access is missing. Open Apps & connections, manage Google Drive, and authorize the missing access.",
    );
  }
  return credential;
}

async function driveFileIsShared(api: OpenClawPluginApi, fileId: string): Promise<boolean> {
  const credential = await connectedDriveCredential(api);
  const search = new URLSearchParams({ fields: "shared,ownedByMe" });
  const file = await driveApiJson<Record<string, unknown>>({
    accessToken: credential.accessToken,
    path: `files/${encodeURIComponent(fileId)}?${search}`,
    auditContext: "google-workspace.drive.files.classify",
  });
  return file.shared === true || file.ownedByMe === false;
}

export function registerGoogleDriveTools(api: OpenClawPluginApi) {
  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_drive_status",
        label: "Check Google Drive connection",
        description:
          "Check the Google Drive OAuth connection saved in Apps & connections. Use this before Drive operations. Do not use browser or desktop tools to access Drive.",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute(_id, _input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const connection = await getWorkspaceConnection(api, "drive");
          const result = connection
            ? {
                connected: true,
                email: connection.email,
                googleAuthorized: connection.googleAuthorized,
              }
            : { connected: false };
          context.assertInvocationCurrent();
          return textResult(JSON.stringify(result), result);
        },
      }),
    },
    { name: "google_drive_status", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_drive_files_list",
        label: "List or search Google Drive files",
        description:
          "List or search files and folders in the connected Google Drive. To inspect a named folder, first search for the folder by name and MIME type, then call this tool again with its returned id as folderId. Keep ids and page tokens for tool chaining; do not show them unless the user asks.",
        parameters: {
          type: "object",
          properties: {
            query: {
              type: "string",
              maxLength: 2000,
              description:
                "Optional Google Drive files.list query, for example: name = 'AskPepio' and mimeType = 'application/vnd.google-apps.folder' and trashed = false.",
            },
            folderId: {
              type: "string",
              maxLength: 256,
              description:
                "Optional folder id returned by an earlier Google Drive result. Lists its direct children.",
            },
            pageSize: { type: "integer", minimum: 1, maximum: 100, default: 50 },
            pageToken: { type: "string", maxLength: 2048 },
          },
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = toolRecord(input);
          const { q, pageSize } = driveSearch(params);
          const search = new URLSearchParams({
            pageSize: String(pageSize),
            spaces: "drive",
            fields: `nextPageToken,incompleteSearch,files(${DRIVE_FILE_FIELDS})`,
            ...(q ? { q } : {}),
            ...(typeof params.pageToken === "string" && params.pageToken
              ? { pageToken: params.pageToken }
              : {}),
          });
          const credential = await connectedDriveCredential(api);
          const result = await driveApiJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: `files?${search}`,
            auditContext: "google-workspace.drive.files.list",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_drive_files_list", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_drive_file_get",
        label: "Get Google Drive file details",
        description:
          "Get metadata for one file or folder using an id returned by Google Drive. This does not read Google Docs or Sheets contents. Do not show the id unless the user asks.",
        parameters: {
          type: "object",
          properties: {
            fileId: { type: "string", minLength: 1, maxLength: 256 },
          },
          required: ["fileId"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const fileId = requiredToolString(toolRecord(input).fileId, "fileId", 256);
          const credential = await connectedDriveCredential(api);
          const search = new URLSearchParams({ fields: DRIVE_FILE_FIELDS });
          const result = await driveApiJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: `files/${encodeURIComponent(fileId)}?${search}`,
            auditContext: "google-workspace.drive.files.get",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_drive_file_get", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_drive_file_download",
        label: "Download a Google Drive file",
        description:
          "Download one binary Drive file by an id returned by Google Drive and attach it to this conversation. Google Docs and Sheets must be read with their dedicated tools or exported first. Files are limited to 25 MiB.",
        parameters: {
          type: "object",
          properties: { fileId: { type: "string", minLength: 1, maxLength: 256 } },
          required: ["fileId"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const fileId = requiredToolString(toolRecord(input).fileId, "fileId", 256);
          const credential = await connectedDriveCredential(api);
          return await downloadDriveBinary({
            accessToken: credential.accessToken,
            fileId,
            signal,
            assertInvocationCurrent: () => context.assertInvocationCurrent(),
          });
        },
      }),
    },
    { name: "google_drive_file_download", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_drive_file_upload",
        label: "Upload a file to Google Drive",
        description:
          "Upload a conversation attachment to Google Drive using its managed mediaId. This tool does not accept local filesystem paths. Files are limited to 25 MiB.",
        parameters: {
          type: "object",
          properties: {
            sourceMediaId: { type: "string", minLength: 1, maxLength: 512 },
            name: { type: "string", minLength: 1, maxLength: 255 },
            mimeType: { type: "string", minLength: 1, maxLength: 255 },
            parentId: { type: "string", minLength: 1, maxLength: 256 },
          },
          required: ["sourceMediaId", "name"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = toolRecord(input);
          const credential = await connectedDriveCredential(api);
          return await uploadDriveBinary({
            accessToken: credential.accessToken,
            sourceMediaId: requiredToolString(params.sourceMediaId, "sourceMediaId", 512),
            name: requiredToolString(params.name, "name", 255),
            mimeType: optionalToolString(params.mimeType, "mimeType", 255),
            parentId: optionalToolString(params.parentId, "parentId", 256),
            signal,
            assertInvocationCurrent: () => context.assertInvocationCurrent(),
          });
        },
      }),
    },
    { name: "google_drive_file_upload", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_drive_file_create",
        label: "Create a Google Drive file or folder",
        description:
          "Create an empty file or folder in the connected Google Drive. Use the folder MIME type to create a folder. This does not upload local file contents.",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", minLength: 1, maxLength: 255 },
            mimeType: { type: "string", minLength: 1, maxLength: 255 },
            parentId: { type: "string", minLength: 1, maxLength: 256 },
          },
          required: ["name"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = toolRecord(input);
          const name = requiredToolString(params.name, "name", 255);
          const mimeType = optionalToolString(params.mimeType, "mimeType", 255);
          const parentId = optionalToolString(params.parentId, "parentId", 256);
          const credential = await connectedDriveCredential(api);
          const search = new URLSearchParams({ fields: DRIVE_FILE_FIELDS });
          const result = await driveApiJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: `files?${search}`,
            method: "POST",
            body: {
              name,
              ...(mimeType ? { mimeType } : {}),
              ...(parentId ? { parents: [parentId] } : {}),
            },
            auditContext: "google-workspace.drive.files.create",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_drive_file_create", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_drive_file_update",
        label: "Update a Google Drive file",
        description:
          "Rename, describe, or move a Google Drive file or folder. Read its metadata first and use only ids returned by Google Drive.",
        parameters: {
          type: "object",
          properties: {
            fileId: { type: "string", minLength: 1, maxLength: 256 },
            name: { type: "string", minLength: 1, maxLength: 255 },
            description: { type: "string", maxLength: 5000 },
            addParentId: { type: "string", minLength: 1, maxLength: 256 },
            removeParentId: { type: "string", minLength: 1, maxLength: 256 },
          },
          required: ["fileId"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = toolRecord(input);
          const fileId = requiredToolString(params.fileId, "fileId", 256);
          const name = optionalToolString(params.name, "name", 255);
          const description = optionalToolString(params.description, "description", 5000);
          const addParentId = optionalToolString(params.addParentId, "addParentId", 256);
          const removeParentId = optionalToolString(params.removeParentId, "removeParentId", 256);
          if (!name && !description && !addParentId && !removeParentId) {
            throw new Error("At least one Drive file update is required");
          }
          const credential = await connectedDriveCredential(api);
          const search = new URLSearchParams({
            fields: DRIVE_FILE_FIELDS,
            ...(addParentId ? { addParents: addParentId } : {}),
            ...(removeParentId ? { removeParents: removeParentId } : {}),
          });
          const result = await driveApiJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: `files/${encodeURIComponent(fileId)}?${search}`,
            method: "PATCH",
            body: { ...(name ? { name } : {}), ...(description ? { description } : {}) },
            auditContext: "google-workspace.drive.files.update",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_drive_file_update", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_drive_file_trash",
        label: "Trash or restore a Google Drive file",
        description: "Move a Google Drive file or folder to trash, or restore it from trash.",
        parameters: {
          type: "object",
          properties: {
            fileId: { type: "string", minLength: 1, maxLength: 256 },
            trashed: { type: "boolean" },
          },
          required: ["fileId", "trashed"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = toolRecord(input);
          const fileId = requiredToolString(params.fileId, "fileId", 256);
          const credential = await connectedDriveCredential(api);
          const search = new URLSearchParams({ fields: DRIVE_FILE_FIELDS });
          const result = await driveApiJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: `files/${encodeURIComponent(fileId)}?${search}`,
            method: "PATCH",
            body: { trashed: params.trashed === true },
            auditContext: "google-workspace.drive.files.trash",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_drive_file_trash", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_drive_permissions_list",
        label: "View Google Drive file sharing",
        description:
          "List the people and links that can access one Google Drive file or folder. Use only file ids returned by Google Drive.",
        parameters: {
          type: "object",
          properties: { fileId: { type: "string", minLength: 1, maxLength: 256 } },
          required: ["fileId"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const fileId = requiredToolString(toolRecord(input).fileId, "fileId", 256);
          const credential = await connectedDriveCredential(api);
          const search = new URLSearchParams({
            fields: "permissions(id,type,role,emailAddress,displayName,domain,allowFileDiscovery)",
          });
          const result = await driveApiJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: `files/${encodeURIComponent(fileId)}/permissions?${search}`,
            auditContext: "google-workspace.drive.permissions.list",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_drive_permissions_list", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_drive_permission_create",
        label: "Share a Google Drive file",
        description:
          "Grant a person reader, commenter, or writer access to a Google Drive file or folder.",
        parameters: {
          type: "object",
          properties: {
            fileId: { type: "string", minLength: 1, maxLength: 256 },
            email: { type: "string", minLength: 3, maxLength: 320 },
            role: { type: "string", enum: ["reader", "commenter", "writer"] },
            sendNotificationEmail: { type: "boolean", default: true },
          },
          required: ["fileId", "email", "role"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = toolRecord(input);
          const fileId = requiredToolString(params.fileId, "fileId", 256);
          const email = requiredToolString(params.email, "email", 320);
          const role = requiredToolString(params.role, "role", 32);
          const credential = await connectedDriveCredential(api);
          const search = new URLSearchParams({
            fields: "id,type,role,emailAddress,displayName",
            sendNotificationEmail: params.sendNotificationEmail === false ? "false" : "true",
          });
          const result = await driveApiJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: `files/${encodeURIComponent(fileId)}/permissions?${search}`,
            method: "POST",
            body: { type: "user", role, emailAddress: email },
            auditContext: "google-workspace.drive.permissions.create",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_drive_permission_create", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_drive_file_delete",
        label: "Permanently delete a Google Drive file",
        description:
          "Permanently delete a Google Drive file or folder. This cannot be undone; prefer google_drive_file_trash unless the user explicitly requests permanent deletion.",
        parameters: {
          type: "object",
          properties: { fileId: { type: "string", minLength: 1, maxLength: 256 } },
          required: ["fileId"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const fileId = requiredToolString(toolRecord(input).fileId, "fileId", 256);
          const credential = await connectedDriveCredential(api);
          await driveApiJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: `files/${encodeURIComponent(fileId)}`,
            method: "DELETE",
            auditContext: "google-workspace.drive.files.delete",
          });
          context.assertInvocationCurrent();
          return textResult("Google Drive file permanently deleted.", { deleted: true, fileId });
        },
      }),
    },
    { name: "google_drive_file_delete", workspaceAccess: false },
  );

  api.on("before_tool_call", async (event, context) => {
    const params = toolRecord(event.params);
    let action:
      | "accessFiles"
      | "viewSharing"
      | "createPrivateFiles"
      | "createSharedFiles"
      | "updatePrivateFiles"
      | "updateSharedFiles"
      | "trashFiles"
      | "manageSharing"
      | "deleteFiles"
      | undefined;
    try {
      if (
        event.toolName === "google_drive_files_list" ||
        event.toolName === "google_drive_file_get" ||
        event.toolName === "google_drive_file_download"
      ) {
        action = "accessFiles";
      } else if (event.toolName === "google_drive_permissions_list") {
        action = "viewSharing";
      } else if (
        event.toolName === "google_drive_file_create" ||
        event.toolName === "google_drive_file_upload"
      ) {
        const parentId = optionalToolString(params.parentId, "parentId", 256);
        action =
          parentId && (await driveFileIsShared(api, parentId))
            ? "createSharedFiles"
            : "createPrivateFiles";
      } else if (event.toolName === "google_drive_file_update") {
        const fileId = requiredToolString(params.fileId, "fileId", 256);
        action = (await driveFileIsShared(api, fileId))
          ? "updateSharedFiles"
          : "updatePrivateFiles";
      } else if (event.toolName === "google_drive_file_trash") {
        action = "trashFiles";
      } else if (event.toolName === "google_drive_permission_create") {
        action = "manageSharing";
      } else if (event.toolName === "google_drive_file_delete") {
        action = "deleteFiles";
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Google Drive authorization is unavailable.";
      return {
        block: true,
        blockReason: `Google Drive could not check this operation. ${message} Reconnect Google Drive in Apps & connections, then try again.`,
      };
    }
    if (!action) {
      return undefined;
    }
    const decision = (await getWorkspaceActionPolicies(api, "drive"))[action];
    const actionLabel = DRIVE_ACTION_LABELS[action];
    if (decision === "deny") {
      return {
        block: true,
        blockReason: `Google Drive ${actionLabel} is set to Deny in Apps & connections.`,
      };
    }
    if (decision === "ask" && context?.trigger !== "cron") {
      if (event.toolName === "google_drive_files_list") {
        const credential = await getWorkspaceCredential(api, "drive");
        if (!credential) {
          return { block: true, blockReason: "Connect Google Drive in Apps & connections." };
        }
        const { q, pageSize } = driveSearch(params);
        return { requireApproval: searchApproval("Google Drive", credential.email, pageSize, q) };
      }
      return {
        requireApproval: {
          title:
            action === "accessFiles" || action === "viewSharing"
              ? "Access Google Drive files"
              : "Change Google Drive",
          description: `Allow Ask Pepio to perform ${actionLabel} in your connected Google Drive?`,
          severity:
            action === "accessFiles" || action === "viewSharing"
              ? ("info" as const)
              : ("warning" as const),
          allowedDecisions: ["allow-once", "deny"] as const,
        },
      };
    }
    return undefined;
  });
}
