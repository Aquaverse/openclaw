import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { textResult } from "openclaw/plugin-sdk/tool-results";
import { guardedGoogleJson } from "./oauth.js";
import { externalJsonResult, requiredToolString, toolRecord } from "./tool-utils.js";
import { GOOGLE_WORKSPACE_SERVICE_SCOPES, type GoogleWorkspaceService } from "./types.js";
import { getWorkspaceConnection, resolveWorkspaceCredential } from "./workspace-oauth.js";
import { getWorkspaceActionPolicies } from "./workspace-policy.js";

const SERVICE_API = {
  sheets: { origin: "https://sheets.googleapis.com", version: "v4" },
  docs: { origin: "https://docs.googleapis.com", version: "v1" },
} as const;

async function connectedCredential(api: OpenClawPluginApi, service: "sheets" | "docs") {
  const credential = await resolveWorkspaceCredential(api, service);
  const requiredScopes = GOOGLE_WORKSPACE_SERVICE_SCOPES[service];
  if (!requiredScopes.every((scope) => credential.scopes.includes(scope))) {
    const label = service === "sheets" ? "Google Sheets" : "Google Docs";
    throw new Error(
      `${label} access is missing. Open Apps & connections, manage ${label}, and authorize the missing access.`,
    );
  }
  return credential;
}

function valuesMatrix(value: unknown): Array<Array<string | number | boolean | null>> {
  if (!Array.isArray(value) || !value.length || value.length > 1000) {
    throw new Error("values must contain between 1 and 1000 rows");
  }
  return value.map((row) => {
    if (!Array.isArray(row) || row.length > 100) {
      throw new Error("each values row must be an array with at most 100 cells");
    }
    return row.map((cell) => {
      if (
        cell !== null &&
        typeof cell !== "string" &&
        typeof cell !== "number" &&
        typeof cell !== "boolean"
      ) {
        throw new Error("sheet cells must be strings, numbers, booleans, or null");
      }
      return cell;
    });
  });
}

async function workspaceApiJson<T>(params: {
  service: "sheets" | "docs";
  accessToken: string;
  path: string;
  auditContext: string;
  method?: "GET" | "POST" | "PUT";
  body?: Record<string, unknown>;
}): Promise<T> {
  const api = SERVICE_API[params.service];
  const label = params.service === "sheets" ? "Google Sheets" : "Google Docs";
  return await guardedGoogleJson<T>({
    url: `${api.origin}/${api.version}/${params.path}`,
    hostname: new URL(api.origin).hostname,
    auditContext: params.auditContext,
    serviceLabel: label,
    init: {
      method: params.method ?? "GET",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        Accept: "application/json",
        ...(params.body ? { "Content-Type": "application/json" } : {}),
      },
      ...(params.body ? { body: JSON.stringify(params.body) } : {}),
    },
  });
}

function registerStatusTool(api: OpenClawPluginApi, service: "sheets" | "docs") {
  const label = service === "sheets" ? "Google Sheets" : "Google Docs";
  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: `google_${service}_status`,
        label: `Check ${label} connection`,
        description: `Check the ${label} OAuth connection saved in Apps & connections. Use this before ${label} operations. Do not look for local credential files or use browser tools.`,
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute(_id, _input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const connection = await getWorkspaceConnection(api, service);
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
    { name: `google_${service}_status`, workspaceAccess: false },
  );
}

export function registerGoogleSheetsAndDocsTools(api: OpenClawPluginApi) {
  registerStatusTool(api, "sheets");

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_sheets_spreadsheet_get",
        label: "Read Google Sheets metadata",
        description:
          "Read spreadsheet metadata and sheet structure by an id returned from google_drive_files_list. To enumerate the account's spreadsheets, use google_drive_files_list with the Google Sheets MIME type first. Do not use local credential files.",
        parameters: {
          type: "object",
          properties: {
            spreadsheetId: { type: "string", minLength: 1, maxLength: 256 },
            ranges: {
              type: "array",
              items: { type: "string", minLength: 1, maxLength: 1000 },
              maxItems: 20,
            },
            includeGridData: { type: "boolean", default: false },
          },
          required: ["spreadsheetId"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = toolRecord(input);
          const spreadsheetId = requiredToolString(params.spreadsheetId, "spreadsheetId", 256);
          const query = new URLSearchParams({
            includeGridData: params.includeGridData === true ? "true" : "false",
          });
          if (Array.isArray(params.ranges)) {
            for (const range of params.ranges) {
              query.append("ranges", requiredToolString(range, "range", 1000));
            }
          }
          const credential = await connectedCredential(api, "sheets");
          const result = await workspaceApiJson<Record<string, unknown>>({
            service: "sheets",
            accessToken: credential.accessToken,
            path: `spreadsheets/${encodeURIComponent(spreadsheetId)}?${query}`,
            auditContext: "google-workspace.sheets.spreadsheets.get",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_sheets_spreadsheet_get", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_sheets_values_get",
        label: "Read Google Sheets values",
        description:
          "Read values from an A1 range in a connected Google spreadsheet. Use spreadsheet ids returned by google_drive_files_list and keep ids internal unless the user asks.",
        parameters: {
          type: "object",
          properties: {
            spreadsheetId: { type: "string", minLength: 1, maxLength: 256 },
            range: { type: "string", minLength: 1, maxLength: 1000 },
            majorDimension: { type: "string", enum: ["ROWS", "COLUMNS"] },
            valueRenderOption: {
              type: "string",
              enum: ["FORMATTED_VALUE", "UNFORMATTED_VALUE", "FORMULA"],
            },
          },
          required: ["spreadsheetId", "range"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = toolRecord(input);
          const spreadsheetId = requiredToolString(params.spreadsheetId, "spreadsheetId", 256);
          const range = requiredToolString(params.range, "range", 1000);
          const query = new URLSearchParams({
            ...(params.majorDimension === "ROWS" || params.majorDimension === "COLUMNS"
              ? { majorDimension: params.majorDimension }
              : {}),
            ...(typeof params.valueRenderOption === "string"
              ? { valueRenderOption: params.valueRenderOption }
              : {}),
          });
          const credential = await connectedCredential(api, "sheets");
          const result = await workspaceApiJson<Record<string, unknown>>({
            service: "sheets",
            accessToken: credential.accessToken,
            path: `spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}${query.size ? `?${query}` : ""}`,
            auditContext: "google-workspace.sheets.spreadsheets.values.get",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_sheets_values_get", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_sheets_spreadsheet_create",
        label: "Create a Google spreadsheet",
        description: "Create a new private Google spreadsheet with the requested title.",
        parameters: {
          type: "object",
          properties: { title: { type: "string", minLength: 1, maxLength: 255 } },
          required: ["title"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const title = requiredToolString(toolRecord(input).title, "title", 255);
          const credential = await connectedCredential(api, "sheets");
          const result = await workspaceApiJson<Record<string, unknown>>({
            service: "sheets",
            accessToken: credential.accessToken,
            path: "spreadsheets",
            method: "POST",
            body: { properties: { title } },
            auditContext: "google-workspace.sheets.spreadsheets.create",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_sheets_spreadsheet_create", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_sheets_values_update",
        label: "Update Google Sheets values",
        description:
          "Replace values in an A1 range. Values use USER_ENTERED semantics so formulas, dates, and currency are parsed by Google Sheets.",
        parameters: {
          type: "object",
          properties: {
            spreadsheetId: { type: "string", minLength: 1, maxLength: 256 },
            range: { type: "string", minLength: 1, maxLength: 1000 },
            values: { type: "array", minItems: 1, maxItems: 1000, items: { type: "array" } },
          },
          required: ["spreadsheetId", "range", "values"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = toolRecord(input);
          const spreadsheetId = requiredToolString(params.spreadsheetId, "spreadsheetId", 256);
          const range = requiredToolString(params.range, "range", 1000);
          const credential = await connectedCredential(api, "sheets");
          const result = await workspaceApiJson<Record<string, unknown>>({
            service: "sheets",
            accessToken: credential.accessToken,
            path: `spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
            method: "PUT",
            body: { range, majorDimension: "ROWS", values: valuesMatrix(params.values) },
            auditContext: "google-workspace.sheets.spreadsheets.values.update",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_sheets_values_update", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_sheets_spreadsheet_update",
        label: "Edit Google Sheets structure and formatting",
        description:
          "Apply bounded Google Sheets batchUpdate requests for sheet structure, formatting, charts, filters, or spreadsheet properties. Use values tools for cell data.",
        parameters: {
          type: "object",
          properties: {
            spreadsheetId: { type: "string", minLength: 1, maxLength: 256 },
            requests: {
              type: "array",
              minItems: 1,
              maxItems: 100,
              items: { type: "object", additionalProperties: true },
            },
          },
          required: ["spreadsheetId", "requests"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = toolRecord(input);
          const spreadsheetId = requiredToolString(params.spreadsheetId, "spreadsheetId", 256);
          if (
            !Array.isArray(params.requests) ||
            !params.requests.length ||
            params.requests.length > 100
          ) {
            throw new Error("requests must contain between 1 and 100 Google Sheets updates");
          }
          const requests = params.requests.map((request) => toolRecord(request));
          const credential = await connectedCredential(api, "sheets");
          const result = await workspaceApiJson<Record<string, unknown>>({
            service: "sheets",
            accessToken: credential.accessToken,
            path: `spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
            method: "POST",
            body: { requests },
            auditContext: "google-workspace.sheets.spreadsheets.batchUpdate",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_sheets_spreadsheet_update", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_sheets_values_clear",
        label: "Clear Google Sheets values",
        description: "Clear values from an A1 range without deleting the sheet.",
        parameters: {
          type: "object",
          properties: {
            spreadsheetId: { type: "string", minLength: 1, maxLength: 256 },
            range: { type: "string", minLength: 1, maxLength: 1000 },
          },
          required: ["spreadsheetId", "range"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = toolRecord(input);
          const spreadsheetId = requiredToolString(params.spreadsheetId, "spreadsheetId", 256);
          const range = requiredToolString(params.range, "range", 1000);
          const credential = await connectedCredential(api, "sheets");
          const result = await workspaceApiJson<Record<string, unknown>>({
            service: "sheets",
            accessToken: credential.accessToken,
            path: `spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:clear`,
            method: "POST",
            body: {},
            auditContext: "google-workspace.sheets.spreadsheets.values.clear",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_sheets_values_clear", workspaceAccess: false },
  );

  registerStatusTool(api, "docs");

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_docs_document_get",
        label: "Read Google Docs document",
        description:
          "Read a Google Doc by an id returned from google_drive_files_list. To enumerate the account's documents, use google_drive_files_list with the Google Docs MIME type first. Do not use local credential files or show document ids unless the user asks.",
        parameters: {
          type: "object",
          properties: {
            documentId: { type: "string", minLength: 1, maxLength: 256 },
            suggestionsViewMode: {
              type: "string",
              enum: [
                "DEFAULT_FOR_CURRENT_ACCESS",
                "SUGGESTIONS_INLINE",
                "PREVIEW_SUGGESTIONS_ACCEPTED",
                "PREVIEW_WITHOUT_SUGGESTIONS",
              ],
            },
          },
          required: ["documentId"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = toolRecord(input);
          const documentId = requiredToolString(params.documentId, "documentId", 256);
          const query = new URLSearchParams(
            typeof params.suggestionsViewMode === "string"
              ? { suggestionsViewMode: params.suggestionsViewMode }
              : {},
          );
          const credential = await connectedCredential(api, "docs");
          const result = await workspaceApiJson<Record<string, unknown>>({
            service: "docs",
            accessToken: credential.accessToken,
            path: `documents/${encodeURIComponent(documentId)}${query.size ? `?${query}` : ""}`,
            auditContext: "google-workspace.docs.documents.get",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_docs_document_get", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_docs_document_create",
        label: "Create a Google Doc",
        description: "Create a new private Google Doc with the requested title.",
        parameters: {
          type: "object",
          properties: { title: { type: "string", minLength: 1, maxLength: 255 } },
          required: ["title"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const title = requiredToolString(toolRecord(input).title, "title", 255);
          const credential = await connectedCredential(api, "docs");
          const result = await workspaceApiJson<Record<string, unknown>>({
            service: "docs",
            accessToken: credential.accessToken,
            path: "documents",
            method: "POST",
            body: { title },
            auditContext: "google-workspace.docs.documents.create",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_docs_document_create", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "google_docs_document_update",
        label: "Edit a Google Doc",
        description:
          "Apply validated Google Docs batchUpdate requests to an existing document. Read the document first and keep document ids internal.",
        parameters: {
          type: "object",
          properties: {
            documentId: { type: "string", minLength: 1, maxLength: 256 },
            requests: {
              type: "array",
              minItems: 1,
              maxItems: 100,
              items: { type: "object", additionalProperties: true },
            },
          },
          required: ["documentId", "requests"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = toolRecord(input);
          const documentId = requiredToolString(params.documentId, "documentId", 256);
          if (
            !Array.isArray(params.requests) ||
            !params.requests.length ||
            params.requests.length > 100
          ) {
            throw new Error("requests must contain between 1 and 100 Google Docs updates");
          }
          const requests = params.requests.map((request) => toolRecord(request));
          const credential = await connectedCredential(api, "docs");
          const result = await workspaceApiJson<Record<string, unknown>>({
            service: "docs",
            accessToken: credential.accessToken,
            path: `documents/${encodeURIComponent(documentId)}:batchUpdate`,
            method: "POST",
            body: { requests },
            auditContext: "google-workspace.docs.documents.batchUpdate",
          });
          context.assertInvocationCurrent();
          return externalJsonResult(result);
        },
      }),
    },
    { name: "google_docs_document_update", workspaceAccess: false },
  );

  api.on("before_tool_call", async (event, context) => {
    let service: GoogleWorkspaceService | undefined;
    let action:
      | "accessSpreadsheets"
      | "createSpreadsheets"
      | "updatePrivateSpreadsheetValues"
      | "updateSharedSpreadsheetValues"
      | "editPrivateSpreadsheets"
      | "editSharedSpreadsheets"
      | "clearSpreadsheetValues"
      | "accessDocuments"
      | "createDocuments"
      | "editPrivateDocuments"
      | "editSharedDocuments"
      | undefined;
    if (
      event.toolName === "google_sheets_spreadsheet_get" ||
      event.toolName === "google_sheets_values_get"
    ) {
      service = "sheets";
      action = "accessSpreadsheets";
    } else if (event.toolName === "google_sheets_spreadsheet_create") {
      service = "sheets";
      action = "createSpreadsheets";
    } else if (event.toolName === "google_sheets_values_update") {
      service = "sheets";
      action = "updateSharedSpreadsheetValues";
    } else if (event.toolName === "google_sheets_values_clear") {
      service = "sheets";
      action = "clearSpreadsheetValues";
    } else if (event.toolName === "google_sheets_spreadsheet_update") {
      service = "sheets";
      action = "editSharedSpreadsheets";
    } else if (event.toolName === "google_docs_document_get") {
      service = "docs";
      action = "accessDocuments";
    } else if (event.toolName === "google_docs_document_create") {
      service = "docs";
      action = "createDocuments";
    } else if (event.toolName === "google_docs_document_update") {
      service = "docs";
      action = "editSharedDocuments";
    }
    if (!service || !action) {
      return undefined;
    }
    const decision = (await getWorkspaceActionPolicies(api, service))[action];
    const label = service === "sheets" ? "Google Sheets" : "Google Docs";
    if (decision === "deny") {
      return {
        block: true,
        blockReason: `${label} access is set to Deny in Apps & connections.`,
      };
    }
    if (decision === "ask" && context?.trigger !== "cron") {
      return {
        requireApproval: {
          title: `Access ${label}`,
          description: `Allow Ask Pepio to access content in your connected ${label}?`,
          severity: "info" as const,
          allowedDecisions: ["allow-once", "deny"] as const,
        },
      };
    }
    return undefined;
  });
}
