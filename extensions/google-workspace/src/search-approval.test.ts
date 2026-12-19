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
