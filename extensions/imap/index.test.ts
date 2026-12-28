import assert from "node:assert/strict";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import {
  createPluginRegistryFixture,
  registerVirtualTestPlugin,
} from "openclaw/plugin-sdk/plugin-test-contracts";
import { expect, it, vi } from "vitest";
import plugin from "./index.js";
import manifest from "./openclaw.plugin.json" with { type: "json" };
import { testEmailConnection } from "./src/mail-client.js";

vi.mock("./src/mail-client.js", () => ({
  testEmailConnection: vi.fn(async () => ({ imap: "ok", smtp: "ok" })),
}));

function register(registrationMode: "full" | "tool-discovery" = "full") {
  const registerTool = vi.fn();
  const registerGatewayMethod = vi.fn();
  const registerService = vi.fn();
  const on = vi.fn();
  plugin.register(
    createTestPluginApi({
      id: "imap",
      registrationMode,
      pluginConfig: {
        accounts: {
          work: {
            email: "person@example.com",
            from: "person@example.com",
            host: "imap.example.com",
            user: "person",
            password: "fixture-password",
            smtp: { host: "smtp.example.com", port: 587, security: "starttls" },
          },
        },
      },
      registerTool,
      registerGatewayMethod,
      registerService,
      on,
    }),
  );
  return { registerTool, registerGatewayMethod, registerService, on };
}

it("registers email tools, connectivity testing, and the optional watcher service", () => {
  const registered = register();
  expect(registered.registerTool.mock.calls.map(([, options]) => options.name)).toEqual([
    "email_accounts",
    "email_mailboxes",
    "email_search",
    "email_read",
    "email_draft",
    "email_send",
  ]);
  expect(registered.registerGatewayMethod).toHaveBeenCalledWith(
    "email.testConnection",
    expect.any(Function),
    { scope: "operator.admin", profileAccess: "required" },
  );
  expect(registered.registerService).toHaveBeenCalledOnce();
});

it("tests edited settings with the existing account password", async () => {
  const registered = register();
  const handler = registered.registerGatewayMethod.mock.calls.find(
    ([method]) => method === "email.testConnection",
  )?.[1];
  assert(handler, "missing email.testConnection handler");
  const respond = vi.fn();
  await handler({
    params: {
      accountId: "work",
      account: {
        email: "person@example.com",
        from: "person@example.com",
        host: "new-imap.example.com",
        user: "person",
        password: { source: "store", provider: "default", id: "OPENCLAW_EMAIL_EXISTING" },
        smtp: { host: "new-smtp.example.com", port: 587, security: "starttls" },
      },
    },
    respond,
  });
  expect(testEmailConnection).toHaveBeenCalledWith(
    expect.objectContaining({
      host: "new-imap.example.com",
      password: "fixture-password",
      smtp: expect.objectContaining({ host: "new-smtp.example.com" }),
    }),
    undefined,
    expect.any(Function),
  );
  expect(respond).toHaveBeenCalledWith(true, { imap: "ok", smtp: "ok" });
});

it("exposes email tools during tool discovery without starting runtime services", () => {
  const registered = register("tool-discovery");
  expect(registered.registerTool.mock.calls.map(([, options]) => options.name)).toEqual([
    "email_accounts",
    "email_mailboxes",
    "email_search",
    "email_read",
    "email_draft",
    "email_send",
  ]);
  expect(registered.registerGatewayMethod).not.toHaveBeenCalled();
  expect(registered.registerService).not.toHaveBeenCalled();
});

it("admits every email tool through the manifest ownership contract", () => {
  const fixture = createPluginRegistryFixture();
  registerVirtualTestPlugin({
    ...fixture,
    ...plugin,
    contracts: manifest.contracts,
    register: plugin.register,
  });
  expect(fixture.registry.registry.diagnostics).toEqual([]);
  expect(fixture.registry.registry.tools.flatMap((tool) => tool.names)).toEqual([
    "email_accounts",
    "email_mailboxes",
    "email_search",
    "email_read",
    "email_draft",
    "email_send",
  ]);
});

it("loads by default so first-time connection testing is available", () => {
  expect(manifest.enabledByDefault).toBe(true);
  expect(manifest.activation.onStartup).toBe(true);
});

it("requires one-time approval for interactive sends but admits scheduled sends", async () => {
  const { on } = register();
  const hook = on.mock.calls.find(([name]) => name === "before_tool_call")?.[1];
  assert(hook, "missing before_tool_call hook");
  expect(hook({ toolName: "email_search", params: { account: "work" } })).toBeUndefined();
  expect(hook({ toolName: "email_draft", params: { account: "work" } })).toBeUndefined();
  expect(
    hook({
      toolName: "email_send",
      params: { account: "work", to: ["recipient@example.com"], subject: "Status" },
    }),
  ).toMatchObject({
    requireApproval: {
      title: "Send email",
      allowedDecisions: ["allow-once", "deny"],
    },
  });
  expect(
    hook(
      {
        toolName: "email_send",
        params: { account: "work", to: ["recipient@example.com"], subject: "Status" },
      },
      { toolName: "email_send", trigger: "cron" },
    ),
  ).toBeUndefined();
  expect(
    hook(
      {
        toolName: "email_send",
        params: { account: "work", to: ["recipient@example.com"], subject: "Status" },
      },
      { toolName: "email_send", trigger: "memory" },
    ),
  ).toMatchObject({ requireApproval: { allowedDecisions: ["allow-once", "deny"] } });
});
