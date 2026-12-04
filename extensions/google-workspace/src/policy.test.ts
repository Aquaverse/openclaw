import type { PluginStateKeyedStore } from "openclaw/plugin-sdk/plugin-state-runtime";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import { createPluginRuntimeMock } from "openclaw/plugin-sdk/plugin-test-runtime";
import { expect, it } from "vitest";
import {
  deleteGmailActionPolicies,
  ensureGmailActionPolicies,
  getGmailActionPolicies,
  setGmailActionPolicy,
} from "./policy.js";

function fixture() {
  const runtime = createPluginRuntimeMock();
  const values = new Map<string, unknown>();
  const revisions = new Map<string, number>();
  runtime.state.openKeyedStoreV2 = (<T>() => {
    const comparison = (key: string) => String(revisions.get(key) ?? 0);
    const store = {
      async lookup(key: string) {
        return values.get(key) as T | undefined;
      },
      async observe(key: string) {
        return { value: values.get(key) as T | undefined, comparison: comparison(key) };
      },
      async compareAndApply(key: string, expected: string, intent: { action: string; value?: T }) {
        if (comparison(key) !== expected) {
          return {
            status: "conflict" as const,
            current: { value: values.get(key) as T | undefined, comparison: comparison(key) },
          };
        }
        if (intent.action === "set") {
          values.set(key, intent.value);
        } else if (intent.action === "delete") {
          values.delete(key);
        }
        revisions.set(key, (revisions.get(key) ?? 0) + 1);
        return { status: "applied" as const };
      },
      async register(key: string, value: T) {
        values.set(key, value);
        revisions.set(key, (revisions.get(key) ?? 0) + 1);
      },
      async registerIfAbsent(key: string, value: T) {
        if (values.has(key)) {
          return false;
        }
        values.set(key, value);
        revisions.set(key, (revisions.get(key) ?? 0) + 1);
        return true;
      },
      async delete(key: string) {
        const deleted = values.delete(key);
        revisions.set(key, (revisions.get(key) ?? 0) + 1);
        return deleted;
      },
      async clear() {
        values.clear();
        revisions.clear();
      },
    };
    return store as PluginStateKeyedStore<T, 2>;
  }) as typeof runtime.state.openKeyedStoreV2;
  return createTestPluginApi({ id: "google-workspace", runtime });
}

it("keeps independent action policies for each Gmail account", async () => {
  const api = fixture();
  await ensureGmailActionPolicies(api, "first");
  await ensureGmailActionPolicies(api, "second");

  await setGmailActionPolicy(api, "first", "send", "deny");
  await setGmailActionPolicy(api, "second", "read", "ask");

  await expect(getGmailActionPolicies(api, "first")).resolves.toEqual({
    accessDrafts: "allow",
    accessLabels: "allow",
    search: "allow",
    read: "allow",
    draft: "allow",
    manageLabels: "allow",
    markRead: "allow",
    import: "allow",
    send: "deny",
    trash: "allow",
  });
  await expect(getGmailActionPolicies(api, "second")).resolves.toEqual({
    accessDrafts: "allow",
    accessLabels: "allow",
    search: "allow",
    read: "ask",
    draft: "allow",
    manageLabels: "allow",
    markRead: "allow",
    import: "allow",
    send: "ask",
    trash: "allow",
  });
});

it("returns defaults after an account policy is removed", async () => {
  const api = fixture();
  await setGmailActionPolicy(api, "first", "send", "deny");
  await deleteGmailActionPolicies(api, "first");

  await expect(getGmailActionPolicies(api, "first")).resolves.toEqual({
    accessDrafts: "allow",
    accessLabels: "allow",
    search: "allow",
    read: "allow",
    draft: "allow",
    manageLabels: "allow",
    markRead: "allow",
    import: "allow",
    send: "ask",
    trash: "allow",
  });
});
