import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { wrapExternalContent } from "openclaw/plugin-sdk/security-runtime";
import { textResult } from "openclaw/plugin-sdk/tool-results";
import { projectGmailMessage } from "./gmail-message.js";
import { gmailPlacement, verifyGmailPlacement } from "./gmail-placement.js";
import { checkLegacyGmailRoute, registerGmailRouting } from "./gmail-routing.js";
import { downloadGmailAttachment } from "./google-file-transfer.js";
import {
  GmailSelectionError,
  gmailApiJson,
  listGmailAccounts,
  resolveGmailCredential,
  selectGmailCredential,
} from "./oauth.js";
import { getGmailActionPolicies } from "./policy.js";
import { searchApproval } from "./tool-utils.js";
import {
  GMAIL_PERMISSION_SCOPES,
  type GmailAction,
  type GmailCredential,
  type GmailPermission,
} from "./types.js";

const ACCOUNT = {
  type: "string",
  description:
    "Connected Gmail account email. Omit only when exactly one Gmail account is connected.",
  maxLength: 320,
};

const ADDRESS_LIST = { type: "array", items: { type: "string" }, minItems: 1 };
const MESSAGE_IDS = {
  type: "array",
  items: { type: "string", minLength: 1, maxLength: 256 },
  minItems: 1,
  maxItems: 50,
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function strings(value: unknown, name: string): string[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    !value.every((item) => typeof item === "string" && item.trim())
  ) {
    throw new Error(`${name} must contain at least one non-empty value`);
  }
  return value.map((item) => String(item).trim());
}

function requirePermission(credential: GmailCredential, permission: GmailPermission): void {
  const scopes = new Set(credential.scopes);
  if (GMAIL_PERMISSION_SCOPES[permission].every((scope) => scopes.has(scope))) {
    return;
  }
  throw new Error(
    `The Gmail account ${credential.email} is missing ${permission} access. Open Apps & connections, manage Gmail, and authorize the missing access.`,
  );
}

function gmailActionForTool(toolName: string): GmailAction | undefined {
  switch (toolName) {
    case "gmail_drafts_list":
      return "accessDrafts";
    case "gmail_labels_list":
      return "accessLabels";
    case "gmail_search":
      return "search";
    case "gmail_read":
    case "gmail_attachment_download":
      return "read";
    case "gmail_draft":
      return "draft";
    case "gmail_labels_modify":
      return "manageLabels";
    case "gmail_mark":
      return "markRead";
    case "gmail_import":
      return "import";
    case "gmail_send":
      return "send";
    case "gmail_trash":
      return "trash";
    default:
      return undefined;
  }
}

function approvalForAction(
  action: Exclude<GmailAction, "search">,
  params: Record<string, unknown>,
) {
  if (action === "send") {
    const recipients = Array.isArray(params.to) ? params.to.join(", ") : "unknown recipients";
    return {
      title: "Send email",
      description: `Send “${(typeof params.subject === "string" ? params.subject : "(no subject)").slice(0, 160)}” to ${recipients.slice(0, 280)}?`,
      severity: "warning" as const,
      allowedDecisions: ["allow-once", "deny"] satisfies Array<
        "allow-always" | "allow-once" | "deny"
      >,
    };
  }
  const labels: Record<Exclude<GmailAction, "send" | "search">, string> = {
    accessDrafts: "Access Gmail drafts",
    accessLabels: "Access Gmail labels",
    read: "Read Gmail message",
    draft: "Save Gmail draft",
    manageLabels: "Apply or remove existing Gmail labels",
    markRead: "Mark Gmail messages read or unread",
    import: "Import email into Gmail",
    trash: "Move Gmail messages to or from trash",
  };
  return {
    title: labels[action],
    description: `Allow Ask Pepio to ${labels[action].toLowerCase()} with this account?`,
    severity:
      action === "accessDrafts" || action === "accessLabels" || action === "read"
        ? ("info" as const)
        : ("warning" as const),
    allowedDecisions: ["allow-once", "deny"] satisfies Array<
      "allow-always" | "allow-once" | "deny"
    >,
  };
}

function cleanHeader(value: string): string {
  return value.replace(/[\r\n]+/gu, " ").trim();
}

function encodeSubject(value: string): string {
  const subject = cleanHeader(value);
  if (/^[\x20-\x7e]*$/u.test(subject)) {
    return subject;
  }
  const chunks: string[] = [];
  let chunk = "";
  for (const character of subject) {
    if (chunk && Buffer.byteLength(chunk + character, "utf8") > 42) {
      chunks.push(chunk);
      chunk = character;
    } else {
      chunk += character;
    }
  }
  if (chunk) {
    chunks.push(chunk);
  }
  return chunks
    .map((part) => `=?UTF-8?B?${Buffer.from(part, "utf8").toString("base64")}?=`)
    .join("\r\n ");
}

export function encodeGmailMessage(input: {
  from: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  text: string;
}): string {
  const headers = [
    `From: ${cleanHeader(input.from)}`,
    ...(input.to?.length ? [`To: ${input.to.map(cleanHeader).join(", ")}`] : []),
    ...(input.cc?.length ? [`Cc: ${input.cc.map(cleanHeader).join(", ")}`] : []),
    ...(input.bcc?.length ? [`Bcc: ${input.bcc.map(cleanHeader).join(", ")}`] : []),
    `Subject: ${encodeSubject(input.subject ?? "")}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
  ];
  return Buffer.from(`${headers.join("\r\n")}\r\n\r\n${input.text}`, "utf8").toString("base64url");
}

export function registerGmailTools(api: OpenClawPluginApi) {
  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "gmail_accounts",
        label: "Find Gmail accounts",
        description:
          "List Gmail accounts connected through Google OAuth. Prefer these dedicated Gmail accounts over a matching generic IMAP account.",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute(_id, _input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const accounts = await listGmailAccounts(api);
          const result = { accounts, count: accounts.length };
          context.assertInvocationCurrent();
          return textResult(JSON.stringify(result), result);
        },
      }),
    },
    { name: "gmail_accounts", workspaceAccess: false },
  );

  for (const collection of ["drafts", "labels"] as const) {
    const action = collection === "drafts" ? "accessDrafts" : "accessLabels";
    const toolName = collection === "drafts" ? "gmail_drafts_list" : "gmail_labels_list";
    api.registerTool(
      {
        contextVersion: 2,
        create: (context) => ({
          name: toolName,
          label: collection === "drafts" ? "Access Gmail drafts" : "Access Gmail labels",
          description:
            collection === "drafts"
              ? "List drafts in a connected Gmail account."
              : "List labels in a connected Gmail account.",
          parameters: {
            type: "object",
            properties: {
              account: ACCOUNT,
              ...(collection === "drafts"
                ? { limit: { type: "integer", minimum: 1, maximum: 50, default: 20 } }
                : {}),
            },
            additionalProperties: false,
          },
          async execute(_id, input, signal) {
            context.assertInvocationCurrent();
            signal?.throwIfAborted();
            const params = record(input);
            const credential = await resolveGmailCredential(api, params.account);
            requirePermission(credential, "read");
            const suffix =
              collection === "drafts"
                ? `?${new URLSearchParams({ maxResults: String(typeof params.limit === "number" ? params.limit : 20) })}`
                : "";
            const result = await gmailApiJson<Record<string, unknown>>({
              accessToken: credential.accessToken,
              path: `users/me/${collection}${suffix}`,
              auditContext: `google-workspace.gmail.${action}`,
            });
            context.assertInvocationCurrent();
            return textResult(
              wrapExternalContent(JSON.stringify(result), { source: "unknown" }),
              result,
            );
          },
        }),
      },
      { name: toolName, workspaceAccess: false },
    );
  }

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "gmail_search",
        label: "Search Gmail",
        description:
          "Search a connected Gmail account with Gmail search syntax. For Gmail queries call this directly, not email_search or tool_describe. Use in:inbox for the inbox and newer_than:1d for the last 24 hours. An empty successful result means no matches. Never substitute a different mailbox on failure.",
        parameters: {
          type: "object",
          properties: {
            account: ACCOUNT,
            query: { type: "string", maxLength: 2000 },
            limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
            pageToken: { type: "string", maxLength: 2048 },
          },
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = record(input);
          const credential = await resolveGmailCredential(api, params.account);
          requirePermission(credential, "read");
          const query = new URLSearchParams({
            maxResults: String(typeof params.limit === "number" ? params.limit : 20),
            ...(typeof params.query === "string" && params.query ? { q: params.query } : {}),
            ...(typeof params.pageToken === "string" && params.pageToken
              ? { pageToken: params.pageToken }
              : {}),
          });
          const result = await gmailApiJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: `users/me/messages?${query}`,
            auditContext: "google-workspace.gmail.search",
          });
          context.assertInvocationCurrent();
          return textResult(
            wrapExternalContent(JSON.stringify(result), { source: "unknown" }),
            result,
          );
        },
      }),
    },
    { name: "gmail_search", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "gmail_read",
        label: "Read Gmail message",
        description: "Read one Gmail message by the id returned from gmail_search.",
        parameters: {
          type: "object",
          properties: {
            account: ACCOUNT,
            messageId: { type: "string", minLength: 1, maxLength: 256 },
          },
          required: ["messageId"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = record(input);
          const credential = await resolveGmailCredential(api, params.account);
          requirePermission(credential, "read");
          const messageId = encodeURIComponent(String(params.messageId));
          const raw = await gmailApiJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: `users/me/messages/${messageId}?format=full`,
            auditContext: "google-workspace.gmail.read",
          });
          const result = projectGmailMessage(raw);
          context.assertInvocationCurrent();
          return textResult(
            wrapExternalContent(JSON.stringify(result), { source: "unknown" }),
            result,
          );
        },
      }),
    },
    { name: "gmail_read", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "gmail_attachment_download",
        label: "Download Gmail attachment",
        description:
          "Download one attachment from a message returned by gmail_read and attach it to this conversation. Pass the messageId, attachmentId, filename, and mimeType from gmail_read. Attachments are limited to 25 MiB.",
        parameters: {
          type: "object",
          properties: {
            account: ACCOUNT,
            messageId: { type: "string", minLength: 1, maxLength: 256 },
            attachmentId: { type: "string", minLength: 1, maxLength: 2048 },
            filename: { type: "string", maxLength: 512 },
            mimeType: { type: "string", maxLength: 255 },
          },
          required: ["messageId", "attachmentId"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = record(input);
          const credential = await resolveGmailCredential(api, params.account);
          requirePermission(credential, "read");
          return await downloadGmailAttachment({
            accessToken: credential.accessToken,
            messageId: String(params.messageId),
            attachmentId: String(params.attachmentId),
            filename:
              typeof params.filename === "string" && params.filename.trim()
                ? params.filename
                : "gmail-attachment",
            mimeType:
              typeof params.mimeType === "string" && params.mimeType.trim()
                ? params.mimeType
                : "application/octet-stream",
            signal,
            assertInvocationCurrent: () => context.assertInvocationCurrent(),
          });
        },
      }),
    },
    { name: "gmail_attachment_download", workspaceAccess: false },
  );

  for (const action of ["draft", "send"] as const) {
    api.registerTool(
      {
        contextVersion: 2,
        create: (context) => ({
          name: `gmail_${action}`,
          label: action === "draft" ? "Save Gmail draft" : "Send Gmail message",
          description:
            action === "draft"
              ? "Save a plain-text draft in a connected Gmail account. Add sending access in Apps & connections first."
              : "Send a plain-text message from a connected Gmail account. Interactive sends follow the account's saved Always allow, Ask every time, or Deny policy; cron sends bypass Ask but still honor Deny. For a meeting notice reuse the agreed draft, recipients and time zone from this conversation. Schedule future delivery via automations, never send now. Plain email does not book a calendar event, join a call or generate minutes. For formal invitations use an authorized calendar integration if available. Ask only for missing details.",
          parameters: {
            type: "object",
            properties: {
              account: ACCOUNT,
              ...(action === "draft"
                ? { draftId: { type: "string", minLength: 1, maxLength: 256 } }
                : {}),
              to: ADDRESS_LIST,
              cc: ADDRESS_LIST,
              bcc: ADDRESS_LIST,
              subject: { type: "string", maxLength: 998 },
              text: { type: "string", minLength: 1, maxLength: 200000 },
            },
            required: action === "send" ? ["to", "subject", "text"] : ["text"],
            additionalProperties: false,
          },
          async execute(_id, input, signal) {
            context.assertInvocationCurrent();
            signal?.throwIfAborted();
            const params = record(input);
            const credential = await resolveGmailCredential(api, params.account);
            requirePermission(credential, "send");
            const raw = encodeGmailMessage({
              from: credential.email,
              ...(Array.isArray(params.to) ? { to: strings(params.to, "to") } : {}),
              ...(Array.isArray(params.cc) ? { cc: strings(params.cc, "cc") } : {}),
              ...(Array.isArray(params.bcc) ? { bcc: strings(params.bcc, "bcc") } : {}),
              ...(typeof params.subject === "string" ? { subject: params.subject } : {}),
              text: String(params.text),
            });
            const draftId =
              action === "draft" && typeof params.draftId === "string" ? params.draftId.trim() : "";
            const result = await gmailApiJson<Record<string, unknown>>({
              accessToken: credential.accessToken,
              path:
                action === "send"
                  ? "users/me/messages/send"
                  : draftId
                    ? `users/me/drafts/${encodeURIComponent(draftId)}`
                    : "users/me/drafts",
              method: action === "send" || !draftId ? "POST" : "PUT",
              body: action === "send" ? { raw } : { message: { raw } },
              auditContext: `google-workspace.gmail.${action}`,
            });
            context.assertInvocationCurrent();
            return textResult(JSON.stringify(result), result);
          },
        }),
      },
      { name: `gmail_${action}`, workspaceAccess: false },
    );
  }

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "gmail_labels_modify",
        label: "Apply or remove existing Gmail labels",
        description:
          "Apply or remove existing Gmail labels on messages. Creating new labels is unsupported. Do not claim a new label was created.",
        parameters: {
          type: "object",
          properties: {
            account: ACCOUNT,
            messageIds: MESSAGE_IDS,
            addLabelIds: { type: "array", items: { type: "string" }, maxItems: 100 },
            removeLabelIds: { type: "array", items: { type: "string" }, maxItems: 100 },
          },
          required: ["messageIds"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = record(input);
          const addLabelIds = Array.isArray(params.addLabelIds)
            ? params.addLabelIds.map(String)
            : [];
          const removeLabelIds = Array.isArray(params.removeLabelIds)
            ? params.removeLabelIds.map(String)
            : [];
          if (!addLabelIds.length && !removeLabelIds.length) {
            throw new Error("addLabelIds or removeLabelIds is required");
          }
          const credential = await resolveGmailCredential(api, params.account);
          requirePermission(credential, "manage");
          const result = await gmailApiJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: "users/me/messages/batchModify",
            method: "POST",
            body: {
              ids: strings(params.messageIds, "messageIds"),
              addLabelIds,
              removeLabelIds,
            },
            auditContext: "google-workspace.gmail.manageLabels",
          });
          context.assertInvocationCurrent();
          return textResult(JSON.stringify(result), result);
        },
      }),
    },
    { name: "gmail_labels_modify", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "gmail_mark",
        label: "Mark Gmail messages read or unread",
        description: "Mark one or more Gmail messages as read or unread.",
        parameters: {
          type: "object",
          properties: {
            account: ACCOUNT,
            messageIds: MESSAGE_IDS,
            read: { type: "boolean" },
          },
          required: ["messageIds", "read"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = record(input);
          const credential = await resolveGmailCredential(api, params.account);
          requirePermission(credential, "manage");
          const markRead = params.read === true;
          const result = await gmailApiJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: "users/me/messages/batchModify",
            method: "POST",
            body: {
              ids: strings(params.messageIds, "messageIds"),
              addLabelIds: markRead ? [] : ["UNREAD"],
              removeLabelIds: markRead ? ["UNREAD"] : [],
            },
            auditContext: "google-workspace.gmail.markRead",
          });
          context.assertInvocationCurrent();
          return textResult(JSON.stringify(result), result);
        },
      }),
    },
    { name: "gmail_mark", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "gmail_import",
        label: "Import email into Gmail",
        description:
          "Import one complete RFC 822 email. Gmail classifies it. Report the returned location, never assume inbox delivery or remove SPAM.",
        parameters: {
          type: "object",
          properties: {
            account: ACCOUNT,
            rawMessage: { type: "string", minLength: 1, maxLength: 5_000_000 },
          },
          required: ["rawMessage"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = record(input);
          const credential = await resolveGmailCredential(api, params.account);
          requirePermission(credential, "import");
          const imported = await gmailApiJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: "users/me/messages/import",
            method: "POST",
            body: { raw: Buffer.from(String(params.rawMessage), "utf8").toString("base64url") },
            auditContext: "google-workspace.gmail.import",
          });
          context.assertInvocationCurrent();
          const result = await verifyGmailPlacement(api, credential, imported);
          context.assertInvocationCurrent();
          return textResult(JSON.stringify(result), result);
        },
      }),
    },
    { name: "gmail_import", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "gmail_trash",
        label: "Move Gmail messages to or from trash",
        description:
          "Trash or untrash messages. Report the returned location. Untrash does not guarantee INBOX. If inbox restoration was requested, verify INBOX before reporting success and flag any missing or unknown placement.",
        parameters: {
          type: "object",
          properties: {
            account: ACCOUNT,
            messageIds: MESSAGE_IDS,
            operation: { type: "string", enum: ["trash", "untrash"] },
          },
          required: ["messageIds", "operation"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = record(input);
          const operation = params.operation === "untrash" ? "untrash" : "trash";
          const credential = await resolveGmailCredential(api, params.account);
          requirePermission(credential, "manage");
          const messages = [];
          for (const messageId of strings(params.messageIds, "messageIds")) {
            signal?.throwIfAborted();
            const message = await gmailApiJson<Record<string, unknown>>({
              accessToken: credential.accessToken,
              path: `users/me/messages/${encodeURIComponent(messageId)}/${operation}`,
              method: "POST",
              auditContext: `google-workspace.gmail.${operation}`,
            });
            context.assertInvocationCurrent();
            messages.push(
              operation === "untrash"
                ? await verifyGmailPlacement(api, credential, message)
                : gmailPlacement(message),
            );
          }
          const result = { operation, messages };
          context.assertInvocationCurrent();
          return textResult(JSON.stringify(result), result);
        },
      }),
    },
    { name: "gmail_trash", workspaceAccess: false },
  );

  registerGmailRouting(api);
  api.on("before_tool_call", async (event, context) => {
    const action = gmailActionForTool(event.toolName);
    if (!action) {
      const params = record(event.params);
      const route = await checkLegacyGmailRoute(
        api,
        event.toolName,
        params.account,
        context?.trigger === "cron",
      );
      return typeof route === "string"
        ? { requireApproval: approvalForAction(route, params) }
        : route;
    }
    const params = record(event.params);
    let credential: GmailCredential;
    try {
      credential = await selectGmailCredential(api, params.account);
    } catch (error) {
      if (error instanceof GmailSelectionError) {
        return { block: true, blockReason: error.message };
      }
      throw error;
    }
    const decision = (await getGmailActionPolicies(api, credential.accountId))[action];
    if (decision === "deny") {
      return {
        block: true,
        blockReason:
          action === "send"
            ? `Gmail sending is set to Deny for ${credential.email} in Apps & connections.`
            : `${event.toolName} is denied for ${credential.email} in Apps & connections.`,
      };
    }
    if (decision === "ask" && context?.trigger !== "cron") {
      if (action === "search") {
        return {
          requireApproval: searchApproval(
            "Gmail",
            credential.email,
            typeof params.limit === "number" ? params.limit : 20,
            typeof params.query === "string" ? params.query : "",
          ),
        };
      }
      return { requireApproval: approvalForAction(action, params) };
    }
    return undefined;
  });
}
