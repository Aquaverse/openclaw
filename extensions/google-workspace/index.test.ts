import assert from "node:assert/strict";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import {
  createPluginRegistryFixture,
  registerVirtualTestPlugin,
} from "openclaw/plugin-sdk/plugin-test-contracts";
import { expect, it, vi } from "vitest";

const gmailPolicyMocks = vi.hoisted(() => ({
  decision: "ask" as "allow" | "ask" | "deny",
  selectGmailCredential: vi.fn(async () => ({
    accountId: "gmail-account",
    email: "sender@example.com",
  })),
}));

vi.mock("./src/oauth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./src/oauth.js")>()),
  selectGmailCredential: gmailPolicyMocks.selectGmailCredential,
}));

vi.mock("./src/policy.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./src/policy.js")>()),
  getGmailActionPolicies: vi.fn(async () => ({
    accessDrafts: "allow",
    accessLabels: "allow",
    search: "allow",
    read: "allow",
    draft: "allow",
    manageLabels: "allow",
    markRead: "allow",
    import: "allow",
    send: gmailPolicyMocks.decision,
    trash: "allow",
  })),
}));

import plugin from "./index.js";
import manifest from "./openclaw.plugin.json" with { type: "json" };

function register(registrationMode: "full" | "tool-discovery" = "full") {
  const registerTool = vi.fn();
  const registerGatewayMethod = vi.fn();
  const on = vi.fn();
  plugin.register(
    createTestPluginApi({
      id: "google-workspace",
      registrationMode,
      pluginConfig: { oauthClientId: "fixture.apps.googleusercontent.com" },
      registerTool,
      registerGatewayMethod,
      on,
    }),
  );
  return { registerTool, registerGatewayMethod, on };
}

it("registers Gmail tools and Google Workspace connection methods", () => {
  const registered = register();
  expect(registered.registerTool.mock.calls.map(([, options]) => options.name)).toEqual([
    "gmail_accounts",
    "gmail_drafts_list",
    "gmail_labels_list",
    "gmail_search",
    "gmail_read",
    "gmail_draft",
    "gmail_send",
    "gmail_labels_modify",
    "gmail_mark",
    "gmail_import",
    "gmail_trash",
  ]);
  expect(registered.registerGatewayMethod.mock.calls.map(([name]) => name)).toEqual([
    "googleWorkspace.gmail.accounts.list",
    "googleWorkspace.gmail.authorize.begin",
    "googleWorkspace.gmail.authorize.status",
    "googleWorkspace.gmail.authorize.cancel",
    "googleWorkspace.gmail.accounts.disconnect",
    "googleWorkspace.gmail.accounts.disconnectAll",
    "googleWorkspace.gmail.policy.update",
    "googleWorkspace.services.get",
    "googleWorkspace.services.authorize.begin",
    "googleWorkspace.services.authorize.status",
    "googleWorkspace.services.authorize.cancel",
    "googleWorkspace.services.disconnect",
    "googleWorkspace.services.policy.update",
  ]);
});

it("exposes tools during discovery without connection methods", () => {
  const registered = register("tool-discovery");
  expect(registered.registerTool).toHaveBeenCalledTimes(11);
  expect(registered.registerGatewayMethod).not.toHaveBeenCalled();
});

it("admits every Gmail tool through its manifest", () => {
  const fixture = createPluginRegistryFixture();
  registerVirtualTestPlugin({
    ...fixture,
    ...plugin,
    contracts: manifest.contracts,
    register: plugin.register,
  });
  expect(fixture.registry.registry.diagnostics).toEqual([]);
  expect(fixture.registry.registry.tools.flatMap((tool) => tool.names)).toEqual([
    "gmail_accounts",
    "gmail_drafts_list",
    "gmail_labels_list",
    "gmail_search",
    "gmail_read",
    "gmail_draft",
    "gmail_send",
    "gmail_labels_modify",
    "gmail_mark",
    "gmail_import",
    "gmail_trash",
  ]);
});

it("applies per-account Gmail policy while cron bypasses Ask but not Deny", async () => {
  const { on } = register();
  const hook = on.mock.calls.find(([name]) => name === "before_tool_call")?.[1];
  assert(hook, "missing before_tool_call hook");
  gmailPolicyMocks.decision = "ask";
  await expect(
    hook({
      toolName: "gmail_send",
      params: { account: "sender@example.com", to: ["recipient@example.com"], subject: "Hi" },
    }),
  ).resolves.toMatchObject({
    requireApproval: { title: "Send email", allowedDecisions: ["allow-once", "deny"] },
  });
  await expect(
    hook(
      {
        toolName: "gmail_send",
        params: { account: "sender@example.com", to: ["recipient@example.com"], subject: "Hi" },
      },
      { toolName: "gmail_send", trigger: "cron" },
    ),
  ).resolves.toBeUndefined();

  gmailPolicyMocks.decision = "allow";
  await expect(
    hook({
      toolName: "gmail_send",
      params: { account: "sender@example.com", to: ["recipient@example.com"], subject: "Hi" },
    }),
  ).resolves.toBeUndefined();

  gmailPolicyMocks.decision = "deny";
  await expect(
    hook(
      {
        toolName: "gmail_send",
        params: { account: "sender@example.com", to: ["recipient@example.com"], subject: "Hi" },
      },
      { toolName: "gmail_send", trigger: "cron" },
    ),
  ).resolves.toMatchObject({ block: true, blockReason: expect.stringContaining("denied") });
});

it("loads on startup so Apps & connections can discover it", () => {
  expect(manifest.enabledByDefault).toBe(true);
  expect(manifest.activation.onStartup).toBe(true);
});
