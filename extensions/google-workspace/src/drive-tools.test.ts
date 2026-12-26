import assert from "node:assert/strict";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  actionDecisions: {} as Record<string, "allow" | "ask" | "deny">,
  decision: "allow" as "allow" | "ask" | "deny",
  downloadDriveBinary: vi.fn(),
  guardedGoogleJson: vi.fn(),
  getWorkspaceConnection: vi.fn(),
  resolveWorkspaceCredential: vi.fn(),
  uploadDriveBinary: vi.fn(),
}));

vi.mock("./oauth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./oauth.js")>()),
  guardedGoogleJson: mocks.guardedGoogleJson,
}));

// mock-isolation: The managed-media transfer owner has its own production-path contract tests.
vi.mock("./google-file-transfer.js", () => ({
  downloadDriveBinary: mocks.downloadDriveBinary,
  uploadDriveBinary: mocks.uploadDriveBinary,
}));

// mock-isolation: Keep OAuth stores and token refresh outside this tool contract test.
vi.mock("./workspace-oauth.js", () => ({
  getWorkspaceCredential: mocks.getWorkspaceConnection,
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
  const api = createTestPluginApi({ id: "google-workspace", registerTool, on });
  registerGoogleDriveTools(api);
  const tool = (name: string) => {
    const factory = registerTool.mock.calls.find(([, options]) => options?.name === name)?.[0];
    assert(factory && typeof factory !== "function" && "create" in factory, `missing ${name}`);
    const created = factory.create({ assertInvocationCurrent() {} });
    assert(created && !Array.isArray(created), `expected one ${name} tool`);
    return created;
  };
  const beforeToolCall = vi
    .mocked(api.on<"before_tool_call">)
    .mock.calls.find(([name]) => name === "before_tool_call")?.[1];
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
  mocks.downloadDriveBinary.mockResolvedValue({
    content: [{ type: "text", text: "Downloaded report.pdf" }],
    details: { mediaId: "managed-report.pdf" },
  });
  mocks.uploadDriveBinary.mockResolvedValue({
    content: [{ type: "text", text: "uploaded" }],
    details: { id: "uploaded-file" },
  });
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
  assert(folderRequest && childrenRequest);
  expect(folderRequest.searchParams.get("q")).toBe(`(${folderQuery})`);
  expect(childrenRequest.searchParams.get("q")).toBe("'folder-from-drive' in parents");
  expect(childrenRequest.searchParams.get("pageSize")).toBe("50");
  expect(childrenRequest.searchParams.get("fields")).toContain("files(id,name,mimeType");
});

it("applies the saved Drive read policy to interactive and cron calls", async () => {
  const { beforeToolCall } = registeredDriveTools();
  const check = (toolName = "google_drive_files_list", trigger?: "cron") =>
    beforeToolCall(
      { toolName, params: { folderId: "folder-from-drive", fileId: "binary-file" } },
      { toolName, trigger },
    );

  mocks.decision = "ask";
  await expect(check()).resolves.toMatchObject({
    requireApproval: {
      title: "Search Google Drive",
      description: "o***@example.test · ≤ 50",
      detail: "'folder-from-drive' in parents",
    },
  });
  await expect(check("google_drive_file_download")).resolves.toMatchObject({
    requireApproval: { title: "Access Google Drive files" },
  });
  await expect(check("google_drive_files_list", "cron")).resolves.toBeUndefined();

  mocks.actionDecisions.createPrivateFiles = "ask";
  await expect(
    beforeToolCall(
      {
        toolName: "google_drive_file_upload",
        params: { sourceMediaId: "inbound-file-id", name: "report.pdf" },
      },
      { toolName: "google_drive_file_upload" },
    ),
  ).resolves.toMatchObject({ requireApproval: { title: "Change Google Drive" } });

  mocks.decision = "deny";
  const denied = {
    block: true,
    blockReason: "Google Drive file access is set to Deny in Apps & connections.",
  };
  await expect(check()).resolves.toEqual(denied);
  await expect(check("google_drive_files_list", "cron")).resolves.toEqual(denied);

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

it("downloads to managed conversation media and uploads only from a media id", async () => {
  const { tool } = registeredDriveTools();

  const downloaded = await tool("google_drive_file_download").execute("download", {
    fileId: "binary-file",
  });
  const uploaded = await tool("google_drive_file_upload").execute("upload", {
    sourceMediaId: "inbound-file-id",
    name: "quarterly-report.pdf",
    mimeType: "application/pdf",
    parentId: "reports-folder",
  });

  expect(downloaded.details).toEqual({ mediaId: "managed-report.pdf" });
  expect(uploaded.details).toEqual({ id: "uploaded-file" });
  expect(mocks.downloadDriveBinary).toHaveBeenCalledWith(
    expect.objectContaining({
      accessToken: "synthetic-access-token",
      fileId: "binary-file",
    }),
  );
  expect(mocks.uploadDriveBinary).toHaveBeenCalledWith(
    expect.objectContaining({
      accessToken: "synthetic-access-token",
      sourceMediaId: "inbound-file-id",
      name: "quarterly-report.pdf",
      mimeType: "application/pdf",
      parentId: "reports-folder",
    }),
  );
});

it("classifies a create destination from its parent instead of caller input", async () => {
  const { beforeToolCall } = registeredDriveTools();
  mocks.guardedGoogleJson.mockResolvedValue({ shared: true, ownedByMe: true });
  mocks.actionDecisions.createSharedFiles = "ask";

  const result = await beforeToolCall(
    { toolName: "google_drive_file_create", params: { name: "Shared note", parentId: "team" } },
    { toolName: "google_drive_file_create" },
  );

  expect(result).toMatchObject({ requireApproval: { title: "Change Google Drive" } });
  expect(mocks.guardedGoogleJson).toHaveBeenCalledWith(
    expect.objectContaining({ url: expect.stringContaining("/drive/v3/files/team?") }),
  );
});

it("keeps the precise Drive search private until the reviewer decides", async () => {
  const { beforeToolCall } = registeredDriveTools();
  mocks.decision = "ask";
  const query = "name = 'Report' and trashed = false";
  for (let i = 0; i < 2; i++) {
    await expect(
      beforeToolCall(
        { toolName: "google_drive_files_list", params: { query, pageSize: 20 } },
        { toolName: "google_drive_files_list" },
      ),
    ).resolves.toMatchObject({
      requireApproval: {
        title: "Search Google Drive",
        description: "o***@example.test · ≤ 20",
        detail: "(" + query + ")",
        allowedDecisions: ["allow-once", "deny"],
      },
    });
  }
  expect(mocks.guardedGoogleJson).not.toHaveBeenCalled();
});

it("maps Drive preflight authorization failures to an actionable block", async () => {
  const { beforeToolCall } = registeredDriveTools();
  mocks.resolveWorkspaceCredential.mockRejectedValueOnce(new Error("OAuth refresh failed"));
  await expect(
    beforeToolCall(
      {
        toolName: "google_drive_file_create",
        params: { name: "Private folder", parentId: "root" },
      },
      { toolName: "google_drive_file_create" },
    ),
  ).resolves.toMatchObject({
    block: true,
    blockReason: expect.stringContaining("Reconnect Google Drive in Apps & connections"),
  });
});
