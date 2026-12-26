import type { PluginStateKeyedStore } from "openclaw/plugin-sdk/plugin-state-runtime";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import { createPluginRuntimeMock } from "openclaw/plugin-sdk/plugin-test-runtime";
export function workspaceStoreFixture() {
  const runtime = createPluginRuntimeMock();
  const namespaces = new Map<string, Map<string, unknown>>();
  const revisions = new Map<string, Map<string, number>>();
  runtime.state.openKeyedStoreV2 = (<T>(options: { namespace: string }) => {
    const values = namespaces.get(options.namespace) ?? new Map<string, unknown>();
    const namespaceRevisions = revisions.get(options.namespace) ?? new Map<string, number>();
    namespaces.set(options.namespace, values);
    revisions.set(options.namespace, namespaceRevisions);
    const comparison = (key: string) => String(namespaceRevisions.get(key) ?? 0);
    return {
      async entries() {
        return Array.from(values, ([key, value]) => ({ key, value }));
      },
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
        } else {
          values.delete(key);
        }
        namespaceRevisions.set(key, (namespaceRevisions.get(key) ?? 0) + 1);
        return { status: "applied" as const };
      },
      async register(key: string, value: T) {
        values.set(key, value);
        namespaceRevisions.set(key, (namespaceRevisions.get(key) ?? 0) + 1);
      },
      async registerIfAbsent(key: string, value: T) {
        if (values.has(key)) {
          return false;
        }
        values.set(key, value);
        namespaceRevisions.set(key, (namespaceRevisions.get(key) ?? 0) + 1);
        return true;
      },
      async delete(key: string) {
        namespaceRevisions.set(key, (namespaceRevisions.get(key) ?? 0) + 1);
        return values.delete(key);
      },
      async clear() {
        for (const key of values.keys()) {
          namespaceRevisions.set(key, (namespaceRevisions.get(key) ?? 0) + 1);
        }
        values.clear();
      },
    } as PluginStateKeyedStore<T, 2>;
  }) as typeof runtime.state.openKeyedStoreV2;
  return {
    api: createTestPluginApi({
      id: "google-workspace",
      runtime,
      pluginConfig: { oauthClientId: "test", oauthClientSecret: "test" },
    }),
    namespaces,
  };
}
