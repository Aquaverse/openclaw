import type { PluginStateKeyedStore } from "openclaw/plugin-sdk/plugin-state-runtime";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import { createPluginRuntimeMock } from "openclaw/plugin-sdk/plugin-test-runtime";
import { expect, it } from "vitest";
import { getWorkspaceActionPolicies } from "./workspace-policy.js";

function fixture(decisions: Record<string, "allow" | "ask" | "deny">) {
  const runtime = createPluginRuntimeMock();
  runtime.state.openKeyedStoreV2 = (<T>() =>
    ({
      async lookup() {
        return { version: 1, decisions, updatedAt: 1 } as T;
      },
    }) as PluginStateKeyedStore<T, 2>) as typeof runtime.state.openKeyedStoreV2;
  return createTestPluginApi({ id: "google-workspace", runtime });
}

it("projects Muse-aligned defaults for Drive, Sheets, and Docs", async () => {
  const api = fixture({});

  await expect(getWorkspaceActionPolicies(api, "drive")).resolves.toMatchObject({
    createPrivateFiles: "allow",
    createSharedFiles: "ask",
    updatePrivateFiles: "allow",
    updateSharedFiles: "ask",
    trashFiles: "allow",
    manageSharing: "ask",
    deleteFiles: "allow",
  });
  await expect(getWorkspaceActionPolicies(api, "sheets")).resolves.toMatchObject({
    createSpreadsheets: "allow",
    updatePrivateSpreadsheetValues: "allow",
    updateSharedSpreadsheetValues: "ask",
    editPrivateSpreadsheets: "allow",
    editSharedSpreadsheets: "ask",
    clearSpreadsheetValues: "allow",
  });
  await expect(getWorkspaceActionPolicies(api, "docs")).resolves.toMatchObject({
    createDocuments: "allow",
    editPrivateDocuments: "allow",
    editSharedDocuments: "ask",
  });
});

it("projects legacy merged policies onto every replacement action", async () => {
  const api = fixture({ manageFiles: "deny", editSpreadsheets: "deny", editDocuments: "deny" });

  await expect(getWorkspaceActionPolicies(api, "drive")).resolves.toMatchObject({
    createPrivateFiles: "deny",
    createSharedFiles: "deny",
    updatePrivateFiles: "deny",
    updateSharedFiles: "deny",
    trashFiles: "deny",
    deleteFiles: "deny",
  });
  await expect(getWorkspaceActionPolicies(api, "sheets")).resolves.toMatchObject({
    updatePrivateSpreadsheetValues: "deny",
    updateSharedSpreadsheetValues: "deny",
    editPrivateSpreadsheets: "deny",
    editSharedSpreadsheets: "deny",
    clearSpreadsheetValues: "deny",
  });
  await expect(getWorkspaceActionPolicies(api, "docs")).resolves.toMatchObject({
    editPrivateDocuments: "deny",
    editSharedDocuments: "deny",
  });
});
