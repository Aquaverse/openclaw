import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { wrapExternalContent } from "openclaw/plugin-sdk/security-runtime";
import { textResult } from "openclaw/plugin-sdk/tool-results";
import {
  listOutlookAccounts,
  outlookGraphJson,
  requireOutlookPermission,
  resolveOutlookCredential,
  selectOutlookCredential,
} from "./oauth.js";
import { getOutlookActionPolicies } from "./policy.js";
import type { OutlookAction } from "./types.js";

const ACCOUNT = {
  type: "string",
  description:
    "Connected Outlook Mail account email. Omit only when exactly one Outlook Mail account is connected.",
  maxLength: 320,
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

function mailboxFolder(value: unknown): string {
  const folder = typeof value === "string" && value.trim() ? value.trim() : "inbox";
  if (!/^[a-zA-Z0-9_-]{1,80}$/u.test(folder)) {
    throw new Error("folder must be a Microsoft well-known mail folder name");
  }
  return folder;
}

function messageListPath(params: Record<string, unknown>, search = false): string {
  const limit = typeof params.limit === "number" ? Math.max(1, Math.min(50, params.limit)) : 20;
  const select = [
    "id",
    "subject",
    "from",
    "toRecipients",
    "ccRecipients",
    "receivedDateTime",
    "bodyPreview",
    "isRead",
    "hasAttachments",
  ].join(",");
  const query = new URLSearchParams({ $top: String(limit), $select: select });
  if (params.unread === true) {
    query.set("$filter", "isRead eq false");
  }
  if (search) {
    const searchText = typeof params.query === "string" ? params.query.trim() : "";
    if (!searchText) {
      throw new Error("query is required");
    }
    query.set("$search", `"${searchText.replace(/["\\]/gu, " ")}"`);
  }
  if (typeof params.pageToken === "string" && params.pageToken.trim()) {
    query.set("$skip", params.pageToken.trim());
  }
  return `me/mailFolders/${encodeURIComponent(mailboxFolder(params.folder))}/messages?${query}`;
}

function projectAddress(value: unknown): string | undefined {
  const address = record(record(value).emailAddress).address;
  return typeof address === "string" ? address : undefined;
}

function projectAddresses(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map(projectAddress).filter((entry): entry is string => Boolean(entry))
    : [];
}

function projectMessage(value: unknown) {
  const message = record(value);
  return {
    id: typeof message.id === "string" ? message.id : undefined,
    subject: typeof message.subject === "string" ? message.subject : "",
    from: projectAddress(message.from),
    to: projectAddresses(message.toRecipients),
    cc: projectAddresses(message.ccRecipients),
    message_received_at:
      typeof message.receivedDateTime === "string" ? message.receivedDateTime : undefined,
    preview: typeof message.bodyPreview === "string" ? message.bodyPreview : "",
    is_read: message.isRead === true,
    has_attachments: message.hasAttachments === true,
  };
}

function projectMessages(value: unknown) {
  const payload = record(value);
  const messages = Array.isArray(payload.value) ? payload.value.map(projectMessage) : [];
  const next = typeof payload["@odata.nextLink"] === "string" ? payload["@odata.nextLink"] : "";
  const skip = next ? (new URL(next).searchParams.get("$skip") ?? undefined) : undefined;
  return {
    count: messages.length,
    ...(skip ? { next_page_token: skip } : {}),
    retrieved_at: new Date().toISOString(),
    messages,
  };
}

function recipients(values: string[]) {
  return values.map((address) => ({ emailAddress: { address } }));
}

function actionForTool(toolName: string): OutlookAction | undefined {
  switch (toolName) {
    case "outlook_mail_list":
    case "outlook_mail_read":
      return "accessMessages";
    case "outlook_mail_search":
      return "searchMessages";
    case "outlook_mail_delete":
      return "deleteEmails";
    case "outlook_mail_mark":
      return "markRead";
    case "outlook_mail_send":
    case "outlook_mail_reply":
      return "send";
    default:
      return undefined;
  }
}

function approvalForAction(action: OutlookAction, params: Record<string, unknown>) {
  if (action === "send") {
    const recipientsText = Array.isArray(params.to) ? params.to.join(", ") : "the recipients";
    const subject = typeof params.subject === "string" ? params.subject : "Outlook reply";
    return {
      title: "Send Outlook email",
      description: `Send “${subject.slice(0, 160)}” to ${recipientsText.slice(0, 280)}?`,
      severity: "warning" as const,
      allowedDecisions: ["allow-once", "deny"] satisfies Array<
        "allow-always" | "allow-once" | "deny"
      >,
    };
  }
  const labels: Record<Exclude<OutlookAction, "send">, string> = {
    accessMessages: "access Outlook messages",
    searchMessages: "search Outlook messages",
    deleteEmails: "move Outlook messages to Deleted Items",
    markRead: "mark Outlook messages read or unread",
  };
  return {
    title: `Allow Ask Pepio to ${labels[action]}`,
    description: `Allow Ask Pepio to ${labels[action]} with this account?`,
    severity:
      action === "accessMessages" || action === "searchMessages"
        ? ("info" as const)
        : ("warning" as const),
    allowedDecisions: ["allow-once", "deny"] satisfies Array<
      "allow-always" | "allow-once" | "deny"
    >,
  };
}

function externalResult(value: unknown) {
  return textResult(
    wrapExternalContent(JSON.stringify(value), { source: "unknown" }),
    value as Record<string, unknown>,
  );
}

export function registerOutlookMailTools(api: OpenClawPluginApi) {
  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "outlook_mail_accounts",
        label: "Find Outlook Mail accounts",
        description:
          "List Outlook Mail accounts connected through Microsoft OAuth. Prefer these dedicated accounts over a matching generic IMAP account.",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute(_id, _input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const accounts = await listOutlookAccounts(api);
          const result = { accounts, count: accounts.length };
          context.assertInvocationCurrent();
          return textResult(JSON.stringify(result), result);
        },
      }),
    },
    { name: "outlook_mail_accounts", workspaceAccess: false },
  );

  for (const search of [false, true]) {
    const name = search ? "outlook_mail_search" : "outlook_mail_list";
    api.registerTool(
      {
        contextVersion: 2,
        create: (context) => ({
          name,
          label: search ? "Search Outlook Mail" : "List Outlook Mail messages",
          description: search
            ? "Search messages in a connected Outlook Mail account. Prefer this over generic email_search for a matching Outlook address."
            : "List messages in a connected Outlook Mail folder.",
          parameters: {
            type: "object",
            properties: {
              account: ACCOUNT,
              ...(search ? { query: { type: "string", minLength: 1, maxLength: 1000 } } : {}),
              folder: { type: "string", maxLength: 80, default: "inbox" },
              unread: { type: "boolean" },
              limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
              pageToken: { type: "string", maxLength: 64 },
            },
            ...(search ? { required: ["query"] } : {}),
            additionalProperties: false,
          },
          async execute(_id, input, signal) {
            context.assertInvocationCurrent();
            signal?.throwIfAborted();
            const params = record(input);
            const credential = await resolveOutlookCredential(api, params.account);
            requireOutlookPermission(credential, "readWrite");
            const raw = await outlookGraphJson<Record<string, unknown>>({
              accessToken: credential.accessToken,
              path: messageListPath(params, search),
              ...(search ? { headers: { ConsistencyLevel: "eventual" } } : {}),
              auditContext: `outlook-mail.${search ? "search" : "list"}`,
            });
            const result = projectMessages(raw);
            context.assertInvocationCurrent();
            return externalResult(result);
          },
        }),
      },
      { name, workspaceAccess: false },
    );
  }

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "outlook_mail_read",
        label: "Read Outlook Mail message",
        description: "Read one Outlook Mail message by the id returned from list or search.",
        parameters: {
          type: "object",
          properties: {
            account: ACCOUNT,
            messageId: { type: "string", minLength: 1, maxLength: 2048 },
          },
          required: ["messageId"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = record(input);
          const credential = await resolveOutlookCredential(api, params.account);
          requireOutlookPermission(credential, "readWrite");
          const raw = await outlookGraphJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: `me/messages/${encodeURIComponent(String(params.messageId))}?$select=id,subject,from,toRecipients,ccRecipients,receivedDateTime,body,bodyPreview,isRead,hasAttachments`,
            auditContext: "outlook-mail.read",
          });
          const body = record(raw.body);
          const result = {
            ...projectMessage(raw),
            body: typeof body.content === "string" ? body.content : "",
            body_type: typeof body.contentType === "string" ? body.contentType : "text",
          };
          context.assertInvocationCurrent();
          return externalResult(result);
        },
      }),
    },
    { name: "outlook_mail_read", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "outlook_mail_send",
        label: "Send Outlook email",
        description:
          "Send a plain-text email from a connected Outlook account. Interactive sends follow Always allow, Ask every time, or Deny; cron bypasses Ask but still honors Deny.",
        parameters: {
          type: "object",
          properties: {
            account: ACCOUNT,
            to: { type: "array", items: { type: "string" }, minItems: 1 },
            cc: { type: "array", items: { type: "string" } },
            bcc: { type: "array", items: { type: "string" } },
            subject: { type: "string", maxLength: 998 },
            text: { type: "string", minLength: 1, maxLength: 200000 },
          },
          required: ["to", "subject", "text"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = record(input);
          const credential = await resolveOutlookCredential(api, params.account);
          requireOutlookPermission(credential, "send");
          await outlookGraphJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: "me/sendMail",
            method: "POST",
            body: {
              message: {
                subject: String(params.subject),
                body: { contentType: "Text", content: String(params.text) },
                toRecipients: recipients(strings(params.to, "to")),
                ...(Array.isArray(params.cc)
                  ? { ccRecipients: recipients(strings(params.cc, "cc")) }
                  : {}),
                ...(Array.isArray(params.bcc)
                  ? { bccRecipients: recipients(strings(params.bcc, "bcc")) }
                  : {}),
              },
              saveToSentItems: true,
            },
            auditContext: "outlook-mail.send",
          });
          const result = { ok: true, action: "sent", account: credential.email };
          context.assertInvocationCurrent();
          return textResult(JSON.stringify(result), result);
        },
      }),
    },
    { name: "outlook_mail_send", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "outlook_mail_reply",
        label: "Reply with Outlook Mail",
        description:
          "Reply to one Outlook message. Set replyAll only when the user explicitly asks to reply to everyone. Uses the Outlook send policy.",
        parameters: {
          type: "object",
          properties: {
            account: ACCOUNT,
            messageId: { type: "string", minLength: 1, maxLength: 2048 },
            text: { type: "string", minLength: 1, maxLength: 200000 },
            replyAll: { type: "boolean", default: false },
          },
          required: ["messageId", "text"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = record(input);
          const credential = await resolveOutlookCredential(api, params.account);
          requireOutlookPermission(credential, "send");
          const operation = params.replyAll === true ? "replyAll" : "reply";
          await outlookGraphJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: `me/messages/${encodeURIComponent(String(params.messageId))}/${operation}`,
            method: "POST",
            body: { comment: String(params.text) },
            auditContext: `outlook-mail.${operation}`,
          });
          const result = { ok: true, action: operation === "replyAll" ? "replied-all" : "replied" };
          context.assertInvocationCurrent();
          return textResult(JSON.stringify(result), result);
        },
      }),
    },
    { name: "outlook_mail_reply", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "outlook_mail_delete",
        label: "Move Outlook message to Deleted Items",
        description: "Move one Outlook message to Deleted Items. The message remains recoverable.",
        parameters: {
          type: "object",
          properties: {
            account: ACCOUNT,
            messageId: { type: "string", minLength: 1, maxLength: 2048 },
          },
          required: ["messageId"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = record(input);
          const credential = await resolveOutlookCredential(api, params.account);
          requireOutlookPermission(credential, "readWrite");
          await outlookGraphJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: `me/messages/${encodeURIComponent(String(params.messageId))}`,
            method: "DELETE",
            auditContext: "outlook-mail.delete",
          });
          const result = { ok: true, action: "trashed" };
          context.assertInvocationCurrent();
          return textResult(JSON.stringify(result), result);
        },
      }),
    },
    { name: "outlook_mail_delete", workspaceAccess: false },
  );

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => ({
        name: "outlook_mail_mark",
        label: "Mark Outlook message read or unread",
        description: "Mark one Outlook message as read or unread.",
        parameters: {
          type: "object",
          properties: {
            account: ACCOUNT,
            messageId: { type: "string", minLength: 1, maxLength: 2048 },
            read: { type: "boolean" },
          },
          required: ["messageId", "read"],
          additionalProperties: false,
        },
        async execute(_id, input, signal) {
          context.assertInvocationCurrent();
          signal?.throwIfAborted();
          const params = record(input);
          const credential = await resolveOutlookCredential(api, params.account);
          requireOutlookPermission(credential, "readWrite");
          const raw = await outlookGraphJson<Record<string, unknown>>({
            accessToken: credential.accessToken,
            path: `me/messages/${encodeURIComponent(String(params.messageId))}`,
            method: "PATCH",
            body: { isRead: params.read === true },
            auditContext: "outlook-mail.mark",
          });
          const result = {
            ok: true,
            action: params.read === true ? "marked-read" : "marked-unread",
            message: projectMessage(raw),
          };
          context.assertInvocationCurrent();
          return externalResult(result);
        },
      }),
    },
    { name: "outlook_mail_mark", workspaceAccess: false },
  );

  api.on("before_tool_call", async (event, context) => {
    const action = actionForTool(event.toolName);
    if (!action) {
      return undefined;
    }
    const params = record(event.params);
    const credential = await selectOutlookCredential(api, params.account);
    const decision = (await getOutlookActionPolicies(api, credential.accountId))[action];
    if (decision === "deny") {
      return {
        block: true,
        blockReason:
          action === "send"
            ? `Outlook Mail sending is set to Deny for ${credential.email} in Apps & connections.`
            : `${event.toolName} is denied for ${credential.email} in Apps & connections.`,
      };
    }
    if (decision === "ask" && context?.trigger !== "cron") {
      return { requireApproval: approvalForAction(action, params) };
    }
    return undefined;
  });
}
