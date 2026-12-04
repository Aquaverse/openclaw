import assert from "node:assert/strict";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  actionDecisions: {} as Record<string, "allow" | "ask" | "deny">,
  decision: "allow" as "allow" | "ask" | "deny",
  guardedGoogleJson: vi.fn(),
  getWorkspaceConnection: vi.fn(),
  resolveWorkspaceCredential: vi.fn(),
}));

vi.mock("./oauth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./oauth.js")>()),
  guardedGoogleJson: mocks.guardedGoogleJson,
}));

// mock-isolation: Keep OAuth stores and token refresh outside this tool contract test.
vi.mock("./workspace-oauth.js", () => ({
  getWorkspaceConnection: mocks.getWorkspaceConnection,
  resolveWorkspaceCredential: mocks.resolveWorkspaceCredential,
}));

// mock-isolation: Exercise policy routing without opening plugin state stores.
vi.mock("./workspace-policy.js", () => ({
  getWorkspaceActionPolicies: vi.fn(async () => ({
    ...mocks.actionDecisions,
    accessFiles: mocks.decision,
  })),
}));

import { registerGoogleDriveTools } from "./drive-tools.js";

function registeredDriveTools() {
  const registerTool = vi.fn<OpenClawPluginApi["registerTool"]>();
  const on = vi.fn<OpenClawPluginApi["on"]>();
  registerGoogleDriveTools(createTestPluginApi({ id: "google-workspace", registerTool, on }));
  const tool = (name: string) => {
    const factory = registerTool.mock.calls.find(([, options]) => options?.name === name)?.[0];
    assert(factory && typeof factory !== "function" && "create" in factory, `missing ${name}`);
    const created = factory.create({ assertInvocationCurrent() {} });
    assert(created && !Array.isArray(created), `expected one ${name} tool`);
    return created;
  };
  const beforeToolCall = on.mock.calls.find(([name]) => name === "before_tool_call")?.[1];
  assert(beforeToolCall, "missing before_tool_call hook");
  return { tool, beforeToolCall };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.actionDecisions = {};
  mocks.decision = "allow";
  mocks.getWorkspaceConnection.mockResolvedValue({
    service: "drive",
    email: "owner@example.test",
    scopes: ["https://www.googleapis.com/auth/drive"],
    connectedAt: 1,
    updatedAt: 2,
    googleAuthorized: true,
    actionPolicies: { accessFiles: "allow" },
  });
  mocks.resolveWorkspaceCredential.mockResolvedValue({
    service: "drive",
    email: "owner@example.test",
    accessToken: "synthetic-access-token",
    refreshToken: "synthetic-refresh-token",
    expiresAt: Date.now() + 3_600_000,
    scopes: ["https://www.googleapis.com/auth/drive"],
    connectedAt: 1,
    updatedAt: 2,
  });
  mocks.guardedGoogleJson.mockResolvedValue({ files: [] });
});

it("reports the Drive connection saved in Apps & connections", async () => {
  const { tool } = registeredDriveTools();

  const result = await tool("google_drive_status").execute("status", {});

  expect(result.details).toEqual({
    connected: true,
    email: "owner@example.test",
    googleAuthorized: true,
  });
});

it("searches for a named folder and lists children through Drive files.list", async () => {
  const { tool } = registeredDriveTools();
  const list = tool("google_drive_files_list");
  const folderQuery =
    "name = 'AskPepio' and mimeType = 'application/vnd.google-apps.folder' and trashed = false";

  await list.execute("find-folder", { query: folderQuery });
  await list.execute("list-children", { folderId: "folder-from-drive", pageSize: 50 });

  const [folderRequest, childrenRequest] = mocks.guardedGoogleJson.mock.calls.map(
    ([request]) => new URL(request.url),
  );
  expect(folderRequest.searchParams.get("q")).toBe(`(${folderQuery})`);
  expect(childrenRequest.searchParams.get("q")).toBe("'folder-from-drive' in parents");
  expect(childrenRequest.searchParams.get("pageSize")).toBe("50");
  expect(childrenRequest.searchParams.get("fields")).toContain("files(id,name,mimeType");
});

it("applies the saved Drive read policy to interactive and cron calls", async () => {
  const { beforeToolCall } = registeredDriveTools();
  const check = (trigger?: "cron") =>
    beforeToolCall(
      { toolName: "google_drive_files_list", params: { folderId: "folder-from-drive" } },
      trigger ? { toolName: "google_drive_files_list", trigger } : undefined,
    );

  mocks.decision = "ask";
  await expect(check()).resolves.toMatchObject({
    requireApproval: { title: "Access Google Drive files" },
  });
  await expect(check("cron")).resolves.toBeUndefined();

  mocks.decision = "deny";
  const denied = {
    block: true,
    blockReason: "Google Drive file access is set to Deny in Apps & connections.",
  };
  await expect(check()).resolves.toEqual(denied);
  await expect(check("cron")).resolves.toEqual(denied);

  mocks.decision = "allow";
  await expect(check()).resolves.toBeUndefined();
});

it("creates, updates, inspects sharing, shares, trashes, and deletes Drive files", async () => {
  const { tool } = registeredDriveTools();

  await tool("google_drive_file_create").execute("create", {
    name: "Q3 Docs",
    mimeType: "application/vnd.google-apps.folder",
    parentId: "root",
  });
  await tool("google_drive_file_update").execute("rename", {
    fileId: "private-file",
    name: "Q3 Budget",
  });
  await tool("google_drive_file_trash").execute("trash", {
    fileId: "private-file",
    trashed: true,
  });
  await tool("google_drive_permission_create").execute("share", {
    fileId: "private-file",
    email: "reader@example.test",
    role: "reader",
  });
  await tool("google_drive_permissions_list").execute("permissions", {
    fileId: "private-file",
  });
  await tool("google_drive_file_delete").execute("delete", { fileId: "private-file" });

  const requests = mocks.guardedGoogleJson.mock.calls.map(([request]) => request);
  expect(requests).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        url: expect.stringContaining("/drive/v3/files?"),
        init: expect.objectContaining({ method: "POST" }),
      }),
      expect.objectContaining({
        url: expect.stringContaining("/drive/v3/files/private-file?"),
        init: expect.objectContaining({ method: "PATCH" }),
      }),
      expect.objectContaining({
        url: expect.stringContaining("/drive/v3/files/private-file/permissions?"),
        init: expect.objectContaining({ method: "POST" }),
      }),
      expect.objectContaining({
        url: expect.stringContaining("/drive/v3/files/private-file/permissions?"),
        init: expect.objectContaining({ method: "GET" }),
      }),
      expect.objectContaining({
        url: expect.stringContaining("/drive/v3/files/private-file"),
        init: expect.objectContaining({ method: "DELETE" }),
      }),
    ]),
  );
});

it("classifies a create destination from its parent instead of caller input", async () => {
  const { beforeToolCall } = registeredDriveTools();
  mocks.guardedGoogleJson.mockResolvedValue({ shared: true, ownedByMe: true });
  mocks.actionDecisions.createSharedFiles = "ask";

  const result = await beforeToolCall(
    { toolName: "google_drive_file_create", params: { name: "Shared note", parentId: "team" } },
    undefined,
  );

  expect(result).toMatchObject({ requireApproval: { title: "Change Google Drive" } });
  expect(mocks.guardedGoogleJson).toHaveBeenCalledWith(
    expect.objectContaining({ url: expect.stringContaining("/drive/v3/files/team?") }),
  );
});
