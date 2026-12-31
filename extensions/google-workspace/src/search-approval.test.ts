import assert from "node:assert/strict";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import { createPluginRuntimeMock } from "openclaw/plugin-sdk/plugin-test-runtime";
import { expect, it, vi } from "vitest";
import { registerGmailTools } from "./tools.js";

function searchFixture() {
  const on = vi.fn<OpenClawPluginApi["on"]>();
  const runtime = createPluginRuntimeMock();
  const accounts = [{ value: { accountId: "primary", email: "owner@example.test" } }];
  const lookup = vi.fn(async () => ({ decisions: { search: "ask" } }));
  Object.assign(runtime.state, {
    openKeyedStoreV2: () => ({ entries: async () => accounts, lookup }),
  });
  const api = createTestPluginApi({ id: "google-workspace", runtime, on });
  registerGmailTools(api);
  const hook = vi
    .mocked(api.on<"before_tool_call">)
    .mock.calls.find(([name]) => name === "before_tool_call")?.[1];
  assert(hook);
  return {
    lookup,
    search: (account: string, query = "subject:Report") =>
      hook(
        { toolName: "gmail_search", params: { account, query, limit: 20 } },
        { toolName: "gmail_search" },
      ),
  };
}

it.each(["independent@example.test", "unknown-account"])(
  "blocks unmatched selector %s without falling back to Gmail",
  async (account) => {
    const { search, lookup } = searchFixture();
    await expect(search(account)).resolves.toMatchObject({
      block: true,
      blockReason: expect.stringContaining("not connected to Gmail"),
    });
    expect(lookup).not.toHaveBeenCalled();
  },
);

it("keeps full Gmail queries in reviewer-only details and asks again", async () => {
  const { search } = searchFixture();
  const query = "subject:Report " + "from:example.test ".repeat(50) + "in:inbox";
  for (let i = 0; i < 2; i++) {
    await expect(search("primary", query)).resolves.toMatchObject({
      requireApproval: {
        title: "Search Gmail",
        description: "o***@example.test · ≤ 20",
        detail: query,
        allowedDecisions: ["allow-once", "deny"],
      },
    });
  }
});

it("prefers the current Gmail grant per action and never replays a legacy call", async () => {
  const on = vi.fn<OpenClawPluginApi["on"]>();
  const runtime = createPluginRuntimeMock();
  const scopes = ["https://www.googleapis.com/auth/gmail.readonly"];
  const accounts = [{ value: { accountId: "one", email: "one@example.test", scopes } }];
  const entries = vi.fn(async () => accounts);
  const lookup = vi.fn(async () => ({ decisions: { send: "ask" } }));
  Object.assign(runtime.state, { openKeyedStoreV2: () => ({ entries, lookup }) });
  const api = createTestPluginApi({ id: "google-workspace", runtime, on });
  registerGmailTools(api);
  const before = vi
    .mocked(api.on<"before_tool_call">)
    .mock.calls.find(([name]) => name === "before_tool_call")?.[1];
  const prompt = vi
    .mocked(api.on<"before_prompt_build">)
    .mock.calls.find(([name]) => name === "before_prompt_build")?.[1];
  assert(before && prompt);
  const call = (toolName: string, account?: string) =>
    before({ toolName, params: { account } }, { toolName, trigger: "cron" });
  const guide = (names: string[]) =>
    prompt(
      { prompt: "check mail", messages: [] },
      {
        toolAuthority: {
          fingerprint: "test",
          allows: (name) => names.includes(name),
          assertActive() {},
        },
      },
    );
  await expect(guide(["gmail_read"])).resolves.toBeUndefined();
  expect(entries).not.toHaveBeenCalled();
  await expect(guide(["gmail_read", "gmail_message_get"])).resolves.toMatchObject({
    prependContext: expect.stringContaining("gmail_read"),
  });
  await expect(call("gmail_message_get")).resolves.toMatchObject({
    block: true,
    blockReason: expect.stringContaining("gmail_read"),
  });
  await expect(call("gmail_message_send")).resolves.toBeUndefined();
  await expect(
    before(
      { toolName: "gmail_message_send", params: { to: ["qa@example.test"], subject: "test" } },
      { toolName: "gmail_message_send" },
    ),
  ).resolves.toMatchObject({
    requireApproval: { title: "Send email", allowedDecisions: ["allow-once", "deny"] },
  });
  accounts.push({ value: { accountId: "two", email: "two@example.test", scopes: [] } });
  await expect(call("gmail_message_get")).resolves.toMatchObject({
    block: true,
    blockReason: expect.stringContaining("specify"),
  });
  await expect(call("gmail_message_get", "two@example.test")).resolves.toBeUndefined();
  accounts.pop();
  lookup.mockResolvedValueOnce({ decisions: { send: "deny" } });
  await expect(call("gmail_message_send", "one@example.test")).resolves.toMatchObject({
    block: true,
  });
  scopes.push(
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/gmail.compose",
  );
  await expect(call("gmail_message_send", "one@example.test")).resolves.toMatchObject({
    block: true,
    blockReason: expect.stringContaining("gmail_send"),
  });
  await expect(call("gmail_message_send", "other@example.test")).resolves.toBeUndefined();
  accounts.length = 0;
  await expect(call("gmail_message_send")).resolves.toBeUndefined();
  await expect(guide(["gmail_read", "gmail_message_get"])).resolves.toBeUndefined();
});
