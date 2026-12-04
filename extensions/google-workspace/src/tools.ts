import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { wrapExternalContent } from "openclaw/plugin-sdk/security-runtime";
import { textResult } from "openclaw/plugin-sdk/tool-results";
import {
  gmailApiJson,
  listGmailAccounts,
  resolveGmailCredential,
  selectGmailCredential,
} from "./oauth.js";
import { getGmailActionPolicies } from "./policy.js";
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
    throw new Error(`${name} must contain at least one email address`);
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
    case "gmail_search":
      return "search";
    case "gmail_read":
      return "read";
    case "gmail_draft":
      return "draft";
    case "gmail_send":
      return "send";
    default:
      return undefined;
  }
}

function approvalForAction(action: GmailAction, params: Record<string, unknown>) {
  if (action === "send") {
    const recipients = Array.isArray(params.to) ? params.to.join(", ") : "unknown recipients";
    return {
      title: "Send email",
      description: `Send “${(typeof params.subject === "string" ? params.subject : "(no subject)").slice(0, 160)}” to ${recipients.slice(0, 280)}?`,
      severity: "warning" as const,
      allowedDecisions: ["allow-once", "deny"] as const,
    };
  }
  const labels: Record<Exclude<GmailAction, "send">, string> = {
    search: "Search Gmail",
    read: "Read Gmail message",
    draft: "Save Gmail draft",
  };
  return {
    title: labels[action],
    description: `Allow Ask Pepio to ${labels[action].toLowerCase()} with this account?`,
    severity: action === "draft" ? ("warning" as const) : ("info" as const),
    allowedDecisions: ["allow-once", "deny"] as const,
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

function decodeBody(data: unknown): string | undefined {
  if (typeof data !== "string" || !data) {
    return undefined;
  }
  return Buffer.from(data, "base64url").toString("utf8");
}

function projectMessage(value: unknown): Record<string, unknown> {
  const message = record(value);
  const payload = record(message.payload);
  const headers = Array.isArray(payload.headers)
    ? Object.fromEntries(
        payload.headers.flatMap((item) => {
          const header = record(item);
          return typeof header.name === "string" && typeof header.value === "string"
            ? [[header.name.toLowerCase(), header.value]]
            : [];
        }),
      )
    : {};
  const body = decodeBody(record(payload.body).data);
  const parts = Array.isArray(payload.parts) ? payload.parts.map(record) : [];
  const textPart = parts.find((part) => part.mimeType === "text/plain");
  return {
    id: message.id,
    threadId: message.threadId,
    labelIds: message.labelIds,
    snippet: message.snippet,
    internalDate: message.internalDate,
    headers,
    body: body ?? decodeBody(record(textPart?.body).data),
  };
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

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "gmail_search",
        label: "Search Gmail",
        description:
          "Search a connected Gmail account with Gmail search syntax. Use this instead of generic email_search when the same Gmail address is connected through Google OAuth.",
        parameters: {
          type: "object",
          properties: {
            account: ACCOUNT,
            query: { type: "string", maxLength: 2000 },
            limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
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
          const result = projectMessage(raw);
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
              : "Send a plain-text message from a connected Gmail account. Interactive sends require one-time approval; cron sends use saved automation authority.",
          parameters: {
            type: "object",
            properties: {
              account: ACCOUNT,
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
            const result = await gmailApiJson<Record<string, unknown>>({
              accessToken: credential.accessToken,
              path: action === "send" ? "users/me/messages/send" : "users/me/drafts",
              method: "POST",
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

  api.on("before_tool_call", async (event, context) => {
    const action = gmailActionForTool(event.toolName);
    if (!action) {
      return undefined;
    }
    const params = record(event.params);
    const credential = await selectGmailCredential(api, params.account);
    const decision = (await getGmailActionPolicies(api, credential.accountId))[action];
    if (decision === "deny") {
      return {
        block: true,
        blockReason: `${event.toolName} is denied for ${credential.email} in Apps & connections.`,
      };
    }
    if (decision === "ask" && context?.trigger !== "cron") {
      return { requireApproval: approvalForAction(action, params) };
    }
    return undefined;
  });
}
