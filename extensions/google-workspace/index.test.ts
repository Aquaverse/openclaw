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

it("registers Google Workspace tools and connection methods", () => {
  const registered = register();
  expect(registered.registerTool.mock.calls.map(([, options]) => options.name)).toEqual([
    "gmail_accounts",
    "gmail_drafts_list",
    "gmail_labels_list",
    "gmail_search",
    "gmail_read",
    "gmail_attachment_download",
    "gmail_draft",
    "gmail_send",
    "gmail_labels_modify",
    "gmail_mark",
    "gmail_import",
    "gmail_trash",
    "google_drive_status",
    "google_drive_files_list",
    "google_drive_file_get",
    "google_drive_file_download",
    "google_drive_file_upload",
    "google_drive_file_create",
    "google_drive_file_update",
    "google_drive_file_trash",
    "google_drive_permissions_list",
    "google_drive_permission_create",
    "google_drive_file_delete",
    "google_sheets_status",
    "google_sheets_spreadsheet_get",
    "google_sheets_values_get",
    "google_sheets_spreadsheet_create",
    "google_sheets_values_update",
    "google_sheets_spreadsheet_update",
    "google_sheets_values_clear",
    "google_docs_status",
    "google_docs_document_get",
    "google_docs_document_create",
    "google_docs_document_update",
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
  expect(registered.registerTool).toHaveBeenCalledTimes(34);
  expect(registered.registerGatewayMethod).not.toHaveBeenCalled();
});

it("admits every Google Workspace tool through its manifest", () => {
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
    "gmail_attachment_download",
    "gmail_draft",
    "gmail_send",
    "gmail_labels_modify",
    "gmail_mark",
    "gmail_import",
    "gmail_trash",
    "google_drive_status",
    "google_drive_files_list",
    "google_drive_file_get",
    "google_drive_file_download",
    "google_drive_file_upload",
    "google_drive_file_create",
    "google_drive_file_update",
    "google_drive_file_trash",
    "google_drive_permissions_list",
    "google_drive_permission_create",
    "google_drive_file_delete",
    "google_sheets_status",
    "google_sheets_spreadsheet_get",
    "google_sheets_values_get",
    "google_sheets_spreadsheet_create",
    "google_sheets_values_update",
    "google_sheets_spreadsheet_update",
    "google_sheets_values_clear",
    "google_docs_status",
    "google_docs_document_get",
    "google_docs_document_create",
    "google_docs_document_update",
  ]);
});

it("applies the Gmail send policy to interactive and cron calls", async () => {
  const { on } = register();
  const hook = on.mock.calls.find(([name]) => name === "before_tool_call")?.[1];
  assert(hook, "missing before_tool_call hook");
  const send = (trigger?: "cron") =>
    hook(
      {
        toolName: "gmail_send",
        params: { account: "sender@example.com", to: ["recipient@example.com"], subject: "Hi" },
      },
      trigger ? { toolName: "gmail_send", trigger } : undefined,
    );

  gmailPolicyMocks.decision = "ask";
  await expect(send()).resolves.toMatchObject({
    requireApproval: { title: "Send email", allowedDecisions: ["allow-once", "deny"] },
  });
  await expect(send("cron")).resolves.toBeUndefined();

  gmailPolicyMocks.decision = "allow";
  await expect(send()).resolves.toBeUndefined();
  await expect(send("cron")).resolves.toBeUndefined();

  gmailPolicyMocks.decision = "deny";
  const denied = {
    block: true,
    blockReason: "Gmail sending is set to Deny for sender@example.com in Apps & connections.",
  };
  await expect(send()).resolves.toEqual(denied);
  await expect(send("cron")).resolves.toEqual(denied);
});

it("loads on startup only after the installer enables its configured OAuth client", () => {
  expect(manifest.enabledByDefault).toBe(false);
  expect(manifest.activation.onStartup).toBe(true);
});
