import assert from "node:assert/strict";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  decision: "ask" as "allow" | "ask" | "deny",
  selectOutlookCredential: vi.fn(async () => ({
    accountId: "outlook-account",
    email: "owner@outlook.test",
  })),
}));

vi.mock("./src/oauth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./src/oauth.js")>()),
  selectOutlookCredential: mocks.selectOutlookCredential,
}));

vi.mock("./src/policy.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./src/policy.js")>()),
  getOutlookActionPolicies: vi.fn(async () => ({
    accessMessages: "allow",
    searchMessages: "allow",
    deleteEmails: "allow",
    markRead: "allow",
    send: mocks.decision,
  })),
}));

import plugin from "./index.js";
import manifest from "./openclaw.plugin.json" with { type: "json" };

function register(registrationMode: "full" | "tool-discovery" = "full") {
  const registerTool = vi.fn<OpenClawPluginApi["registerTool"]>();
  const registerGatewayMethod = vi.fn<OpenClawPluginApi["registerGatewayMethod"]>();
  const on = vi.fn<OpenClawPluginApi["on"]>();
  plugin.register(
    createTestPluginApi({
      id: "outlook-mail",
      registrationMode,
      pluginConfig: { oauthClientId: "synthetic-client-id" },
      registerTool,
      registerGatewayMethod,
      on,
    }),
  );
  return { registerTool, registerGatewayMethod, on };
}

it("registers Outlook Mail tools and connection methods", () => {
  const registered = register();
  expect(registered.registerTool.mock.calls.map(([, options]) => options?.name)).toEqual([
    "outlook_mail_accounts",
    "outlook_mail_list",
    "outlook_mail_search",
    "outlook_mail_read",
    "outlook_mail_send",
    "outlook_mail_reply",
    "outlook_mail_delete",
    "outlook_mail_mark",
  ]);
  expect(registered.registerGatewayMethod.mock.calls.map(([name]) => name)).toEqual([
    "outlookMail.accounts.list",
    "outlookMail.authorize.begin",
    "outlookMail.authorize.status",
    "outlookMail.authorize.cancel",
    "outlookMail.accounts.disconnect",
    "outlookMail.accounts.disconnectAll",
    "outlookMail.policy.update",
  ]);
});

it("uses send policy for send and reply, bypassing Ask only for cron", async () => {
  const registered = register();
  const beforeToolCall = registered.on.mock.calls.find(
    ([name]) => name === "before_tool_call",
  )?.[1];
  assert(beforeToolCall);

  mocks.decision = "ask";
  await expect(
    beforeToolCall(
      { toolName: "outlook_mail_send", params: { to: ["recipient@example.test"], subject: "Hi" } },
      undefined,
    ),
  ).resolves.toMatchObject({ requireApproval: { title: "Send Outlook email" } });
  await expect(
    beforeToolCall(
      { toolName: "outlook_mail_reply", params: { messageId: "message" } },
      { toolName: "outlook_mail_reply", trigger: "cron" },
    ),
  ).resolves.toBeUndefined();

  mocks.decision = "allow";
  await expect(
    beforeToolCall({ toolName: "outlook_mail_send", params: {} }, undefined),
  ).resolves.toBeUndefined();

  mocks.decision = "deny";
  await expect(
    beforeToolCall(
      { toolName: "outlook_mail_send", params: {} },
      { toolName: "outlook_mail_send", trigger: "cron" },
    ),
  ).resolves.toMatchObject({
    block: true,
    blockReason: expect.stringContaining("Outlook Mail sending is set to Deny"),
  });
});

it("exposes tools during discovery without connection methods", () => {
  const registered = register("tool-discovery");
  expect(registered.registerTool).toHaveBeenCalledTimes(8);
  expect(registered.registerGatewayMethod).not.toHaveBeenCalled();
});

it("loads on startup only after the installer enables its configured OAuth client", () => {
  expect(manifest.enabledByDefault).toBe(false);
  expect(manifest.activation.onStartup).toBe(true);
});
