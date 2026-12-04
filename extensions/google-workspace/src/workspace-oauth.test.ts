import type { PluginStateKeyedStore } from "openclaw/plugin-sdk/plugin-state-runtime";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import { createPluginRuntimeMock } from "openclaw/plugin-sdk/plugin-test-runtime";
import { expect, it } from "vitest";
import type { GoogleWorkspaceCredential } from "./types.js";
import {
  disconnectWorkspaceService,
  getWorkspaceConnection,
  getWorkspaceCredential,
} from "./workspace-oauth.js";
import { setWorkspaceActionPolicy } from "./workspace-policy.js";

function fixture() {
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
        return values.delete(key);
      },
      async clear() {
        values.clear();
        namespaceRevisions.clear();
      },
    } as PluginStateKeyedStore<T, 2>;
  }) as typeof runtime.state.openKeyedStoreV2;
  return {
    api: createTestPluginApi({ id: "google-workspace", runtime }),
    namespaces,
  };
}

function credential(
  service: "drive" | "sheets" | "docs",
  email: string,
): GoogleWorkspaceCredential {
  return {
    service,
    email,
    accessToken: "synthetic-access-token",
    refreshToken: "synthetic-refresh-token",
    expiresAt: Date.now() + 60_000,
    scopes: [
      service === "drive"
        ? "https://www.googleapis.com/auth/drive"
        : service === "sheets"
          ? "https://www.googleapis.com/auth/spreadsheets"
          : "https://www.googleapis.com/auth/documents",
    ],
    connectedAt: 1,
    updatedAt: 1,
  };
}

it("keeps Drive, Sheets, and Docs credentials independent and disconnects only one service", async () => {
  const { api, namespaces } = fixture();
  namespaces.set(
    "google-workspace-drive-oauth-account-v1",
    new Map([["primary", credential("drive", "drive@example.com")]]),
  );
  namespaces.set(
    "google-workspace-docs-oauth-account-v1",
    new Map([["primary", credential("docs", "docs@example.com")]]),
  );

  await setWorkspaceActionPolicy(api, "drive", "updateSharedFiles", "deny");
  await expect(getWorkspaceConnection(api, "drive")).resolves.toMatchObject({
    email: "drive@example.com",
    googleAuthorized: true,
    actionPolicies: {
      createPrivateFiles: "allow",
      createSharedFiles: "ask",
      updatePrivateFiles: "allow",
      updateSharedFiles: "deny",
      trashFiles: "allow",
      manageSharing: "ask",
      deleteFiles: "allow",
    },
  });

  await disconnectWorkspaceService(api, "drive");
  await expect(getWorkspaceCredential(api, "drive")).resolves.toBeUndefined();
  await expect(getWorkspaceCredential(api, "docs")).resolves.toMatchObject({
    email: "docs@example.com",
  });
});
