import assert from "node:assert/strict";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  actionDecisions: { sheets: {}, docs: {} } as Record<
    "sheets" | "docs",
    Record<string, "allow" | "ask" | "deny">
  >,
  decisions: { sheets: "allow", docs: "allow" } as Record<
    "sheets" | "docs",
    "allow" | "ask" | "deny"
  >,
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
  getWorkspaceActionPolicies: vi.fn(async (_api, service: "sheets" | "docs") =>
    service === "sheets"
      ? { ...mocks.actionDecisions.sheets, accessSpreadsheets: mocks.decisions.sheets }
      : { ...mocks.actionDecisions.docs, accessDocuments: mocks.decisions.docs },
  ),
}));

import { registerGoogleSheetsAndDocsTools } from "./workspace-read-tools.js";

function registeredTools() {
  const registerTool = vi.fn<OpenClawPluginApi["registerTool"]>();
  const on = vi.fn<OpenClawPluginApi["on"]>();
  const api = createTestPluginApi({ id: "google-workspace", registerTool, on });
  registerGoogleSheetsAndDocsTools(api);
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
  mocks.decisions.sheets = "allow";
  mocks.decisions.docs = "allow";
  mocks.actionDecisions.sheets = {};
  mocks.actionDecisions.docs = {};
  mocks.getWorkspaceConnection.mockImplementation(
    async (_api, service: "drive" | "sheets" | "docs") => ({
      service,
      email: "owner@example.test",
      scopes: [
        service === "sheets"
          ? "https://www.googleapis.com/auth/spreadsheets"
          : service === "docs"
            ? "https://www.googleapis.com/auth/documents"
            : "https://www.googleapis.com/auth/drive",
      ],
      connectedAt: 1,
      updatedAt: 2,
      googleAuthorized: true,
      actionPolicies: {},
    }),
  );
  mocks.resolveWorkspaceCredential.mockImplementation(async (_api, service: "sheets" | "docs") => ({
    service,
    email: "owner@example.test",
    accessToken: `synthetic-${service}-access-token`,
    refreshToken: `synthetic-${service}-refresh-token`,
    expiresAt: Date.now() + 3_600_000,
    scopes: [
      service === "sheets"
        ? "https://www.googleapis.com/auth/spreadsheets"
        : "https://www.googleapis.com/auth/documents",
    ],
    connectedAt: 1,
    updatedAt: 2,
  }));
  mocks.guardedGoogleJson.mockResolvedValue({});
});

it("reports Sheets and Docs connections saved in Apps & connections", async () => {
  const { tool } = registeredTools();

  const sheets = await tool("google_sheets_status").execute("sheets-status", {});
  const docs = await tool("google_docs_status").execute("docs-status", {});

  expect(sheets.details).toEqual({
    connected: true,
    email: "owner@example.test",
    googleAuthorized: true,
  });
  expect(docs.details).toEqual(sheets.details);
});

it("reads Sheets and Docs through their saved OAuth credentials", async () => {
  const { tool } = registeredTools();

  await tool("google_sheets_spreadsheet_get").execute("sheet", {
    spreadsheetId: "spreadsheet-from-drive",
    ranges: ["Sheet1!A1:D10"],
  });
  await tool("google_sheets_values_get").execute("values", {
    spreadsheetId: "spreadsheet-from-drive",
    range: "Sheet1!A1:D10",
  });
  await tool("google_docs_document_get").execute("doc", {
    documentId: "document-from-drive",
  });

  const requests = mocks.guardedGoogleJson.mock.calls.map(([request]) => request);
  expect(requests.map((request) => request.url)).toEqual([
    expect.stringMatching(
      /^https:\/\/sheets\.googleapis\.com\/v4\/spreadsheets\/spreadsheet-from-drive\?/u,
    ),
    "https://sheets.googleapis.com/v4/spreadsheets/spreadsheet-from-drive/values/Sheet1!A1%3AD10",
    "https://docs.googleapis.com/v1/documents/document-from-drive",
  ]);
  expect(requests.map((request) => request.init.headers.Authorization)).toEqual([
    "Bearer synthetic-sheets-access-token",
    "Bearer synthetic-sheets-access-token",
    "Bearer synthetic-docs-access-token",
  ]);
});

it("uses the content service account independently from Drive", async () => {
  const { tool } = registeredTools();
  mocks.getWorkspaceConnection.mockImplementation(
    async (_api, service: "drive" | "sheets" | "docs") => ({
      service,
      email: service === "drive" ? "drive@example.test" : "content@example.test",
      scopes: [],
      connectedAt: 1,
      updatedAt: 2,
      googleAuthorized: true,
      actionPolicies: {},
    }),
  );

  await tool("google_sheets_values_get").execute("values", {
    spreadsheetId: "spreadsheet-shared-with-sheets-account",
    range: "Sheet1!A1:D10",
  });

  expect(mocks.guardedGoogleJson).toHaveBeenCalledWith(
    expect.objectContaining({
      url: "https://sheets.googleapis.com/v4/spreadsheets/spreadsheet-shared-with-sheets-account/values/Sheet1!A1%3AD10",
      init: expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer synthetic-sheets-access-token",
        }),
      }),
    }),
  );
});

it("applies each service's read policy without requiring cron approval", async () => {
  const { beforeToolCall } = registeredTools();

  mocks.decisions.sheets = "ask";
  await expect(
    beforeToolCall(
      { toolName: "google_sheets_values_get", params: {} },
      { toolName: "google_sheets_values_get" },
    ),
  ).resolves.toMatchObject({ requireApproval: { title: "Access Google Sheets" } });
  await expect(
    beforeToolCall(
      { toolName: "google_sheets_values_get", params: {} },
      { toolName: "google_sheets_values_get", trigger: "cron" },
    ),
  ).resolves.toBeUndefined();

  mocks.decisions.docs = "deny";
  const denied = {
    block: true,
    blockReason: "Google Docs access is set to Deny in Apps & connections.",
  };
  await expect(
    beforeToolCall(
      { toolName: "google_docs_document_get", params: {} },
      { toolName: "google_docs_document_get" },
    ),
  ).resolves.toEqual(denied);
  await expect(
    beforeToolCall(
      { toolName: "google_docs_document_get", params: {} },
      { toolName: "google_docs_document_get", trigger: "cron" },
    ),
  ).resolves.toEqual(denied);
});

it("uses the conservative shared-edit policy without consulting Drive", async () => {
  const { beforeToolCall } = registeredTools();
  mocks.actionDecisions.sheets.editSharedSpreadsheets = "ask";
  const event = {
    toolName: "google_sheets_spreadsheet_update",
    params: { spreadsheetId: "shared-sheet", requests: [{ addSheet: {} }] },
  };

  await expect(beforeToolCall(event, { toolName: event.toolName })).resolves.toMatchObject({
    requireApproval: { title: "Access Google Sheets" },
  });
  await expect(
    beforeToolCall(event, { toolName: event.toolName, trigger: "cron" }),
  ).resolves.toBeUndefined();

  mocks.actionDecisions.sheets.editSharedSpreadsheets = "deny";
  await expect(beforeToolCall(event, { toolName: event.toolName })).resolves.toEqual({
    block: true,
    blockReason: "Google Sheets access is set to Deny in Apps & connections.",
  });
  expect(mocks.guardedGoogleJson).not.toHaveBeenCalled();
});

it("creates and edits Sheets and Docs through their service APIs", async () => {
  const { tool } = registeredTools();

  await tool("google_sheets_spreadsheet_create").execute("create-sheet", {
    title: "Q3 Budget",
  });
  await tool("google_sheets_values_update").execute("update-sheet", {
    spreadsheetId: "spreadsheet-from-drive",
    range: "Sheet1!A1:B2",
    values: [
      ["Name", "Amount"],
      ["Hosting", 25],
    ],
  });
  await tool("google_sheets_values_clear").execute("clear-sheet", {
    spreadsheetId: "spreadsheet-from-drive",
    range: "Sheet1!A10:B20",
  });
  await tool("google_sheets_spreadsheet_update").execute("format-sheet", {
    spreadsheetId: "spreadsheet-from-drive",
    requests: [
      { updateSpreadsheetProperties: { properties: { title: "Q4 Budget" }, fields: "title" } },
    ],
  });
  await tool("google_docs_document_create").execute("create-doc", { title: "Project Brief" });
  await tool("google_docs_document_update").execute("update-doc", {
    documentId: "document-from-drive",
    requests: [{ insertText: { location: { index: 1 }, text: "Hello" } }],
  });

  const requests = mocks.guardedGoogleJson.mock.calls.map(([request]) => request);
  expect(requests.map((request) => [request.url, request.init.method])).toEqual(
    expect.arrayContaining([
      ["https://sheets.googleapis.com/v4/spreadsheets", "POST"],
      [
        "https://sheets.googleapis.com/v4/spreadsheets/spreadsheet-from-drive/values/Sheet1!A1%3AB2?valueInputOption=USER_ENTERED",
        "PUT",
      ],
      [
        "https://sheets.googleapis.com/v4/spreadsheets/spreadsheet-from-drive/values/Sheet1!A10%3AB20:clear",
        "POST",
      ],
      ["https://sheets.googleapis.com/v4/spreadsheets/spreadsheet-from-drive:batchUpdate", "POST"],
      ["https://docs.googleapis.com/v1/documents", "POST"],
      ["https://docs.googleapis.com/v1/documents/document-from-drive:batchUpdate", "POST"],
    ]),
  );
});

it("requires a snapshot for scheduled writes and stops before PUT on a moved row", async () => {
  const { tool, beforeToolCall } = registeredTools();
  const toolName = "google_sheets_values_update";
  const params = { spreadsheetId: "sample", range: "Plan!A2:B2", values: [["id", "new"]] };
  await expect(
    beforeToolCall({ toolName, params }, { toolName, trigger: "cron" }),
  ).resolves.toMatchObject({ block: true });
  mocks.guardedGoogleJson.mockResolvedValue({ values: [["other", "old"]] });
  for (const expectedValues of [[], [["id", "old"]]]) {
    await expect(tool(toolName).execute("sync", { ...params, expectedValues })).rejects.toThrow(
      /changed/,
    );
  }
  expect(mocks.guardedGoogleJson.mock.calls.map(([call]) => call.init.method)).toEqual([
    "GET",
    "GET",
  ]);
});

it("checks the exact range and account before a guarded write", async () => {
  const { tool } = registeredTools();
  const update = tool("google_sheets_values_update");
  const params = {
    spreadsheetId: "sample",
    range: "'Plan A'!A2:B2",
    values: [[null, "new"]],
    expectedValues: [["id", ""]],
  };
  await expect(update.execute("sync", { ...params, range: "Plan!A2" })).rejects.toThrow(/range/);
  mocks.guardedGoogleJson
    .mockResolvedValueOnce({ values: [["id"]] })
    .mockResolvedValueOnce({ updatedCells: 1 })
    .mockResolvedValueOnce({ values: [["id", "new"]] });
  await expect(update.execute("sync", params)).resolves.toMatchObject({
    details: { verifiedRange: params.range, verificationScope: "range_only" },
  });
  expect(mocks.guardedGoogleJson.mock.calls.map(([call]) => call.init.method)).toEqual([
    "GET",
    "PUT",
    "GET",
  ]);
  expect(mocks.resolveWorkspaceCredential).toHaveBeenCalledTimes(1);
});

it("respects read policy when checking prior values", async () => {
  const { beforeToolCall } = registeredTools();
  const toolName = "google_sheets_values_update";
  const event = { toolName, params: { expectedValues: [] } };
  mocks.decisions.sheets = "ask";
  await expect(beforeToolCall(event, { toolName: event.toolName })).resolves.toMatchObject({
    requireApproval: { title: "Access Google Sheets" },
  });
  await expect(beforeToolCall(event, { toolName, trigger: "cron" })).resolves.toBeUndefined();
  mocks.decisions.sheets = "deny";
  await expect(beforeToolCall(event, { toolName, trigger: "cron" })).resolves.toMatchObject({
    block: true,
  });
});

it("does not confirm a partial or displaced write or replay the PUT", async () => {
  const { tool } = registeredTools();
  for (const values of [[["other", "done"]], [["task", "old"]], []]) {
    mocks.guardedGoogleJson
      .mockResolvedValueOnce({ values: [["task", "old"]] })
      .mockResolvedValueOnce({ updatedCells: 1 })
      .mockResolvedValueOnce({ values });
    await expect(
      tool("google_sheets_values_update").execute("sync", {
        spreadsheetId: "sample",
        range: "Plan!A2:B2",
        expectedValues: [["task", "old"]],
        values: [[null, "done"]],
      }),
    ).rejects.toThrow(/verify.*write/i);
  }
  expect(mocks.guardedGoogleJson.mock.calls.map(([call]) => call.init.method)).toEqual(
    Array.from({ length: 3 }, () => ["GET", "PUT", "GET"]).flat(),
  );
});

it("rejects identical cells returned for a different tab or row without replaying a write", async () => {
  const { tool } = registeredTools();
  const update = tool("google_sheets_values_update");
  const params = {
    spreadsheetId: "sample",
    range: "'Plan'!a2",
    values: [["new"]],
    expectedValues: [["old"]],
  };
  mocks.guardedGoogleJson.mockResolvedValueOnce({ range: "Archive!A2", values: [["old"]] });
  await expect(update.execute("sync", params)).rejects.toThrow(/range/i);
  expect(mocks.guardedGoogleJson).toHaveBeenCalledTimes(1);
  mocks.guardedGoogleJson
    .mockResolvedValueOnce({ range: "Plan!A2:A2", values: [["old"]] })
    .mockResolvedValueOnce({ updatedCells: 1 })
    .mockResolvedValueOnce({ range: "Plan!A3", values: [["new"]] });
  await expect(update.execute("sync", params)).rejects.toThrow(/do not repeat/i);
  expect(mocks.guardedGoogleJson.mock.calls.map(([call]) => call.init.method)).toEqual([
    "GET",
    "GET",
    "PUT",
    "GET",
  ]);
});
