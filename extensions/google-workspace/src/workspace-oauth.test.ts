import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createGmailOAuthOwner, listGmailAccounts, resolveGmailCredential } from "./oauth.js";
import { registerGmailTools } from "./tools.js";
import { GMAIL_PERMISSION_SCOPES } from "./types.js";
import type { GoogleWorkspaceCredential } from "./types.js";
import {
  createWorkspaceOAuthOwner,
  disconnectWorkspaceService,
  getWorkspaceConnection,
  getWorkspaceCredential,
  resolveWorkspaceCredential,
} from "./workspace-oauth.js";
import { setWorkspaceActionPolicy } from "./workspace-policy.js";
import { workspaceStoreFixture } from "./workspace-store.test-support.js";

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
  const { api, namespaces } = workspaceStoreFixture();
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

// mock-isolation: Exercise the credential store and provider error mapping without sending tokens.
const fetchGoogle = vi.hoisted(() => vi.fn());
vi.mock("openclaw/plugin-sdk/ssrf-runtime", () => ({ fetchWithSsrFGuard: fetchGoogle }));

it.each(["drive", "docs", "sheets"] as const)(
  "reports rejected %s access until recovery without losing policy",
  async (service) => {
    const { api, namespaces } = workspaceStoreFixture();
    const saved = credential(service, "demo@example.test");
    namespaces.set(`google-workspace-${service}-oauth-account-v1`, new Map([["primary", saved]]));
    const before = await getWorkspaceConnection(api, service);
    fetchGoogle.mockResolvedValueOnce({
      response: Response.json({ error: "invalid_grant" }, { status: 400 }),
      release: async () => {},
    });
    await expect(resolveWorkspaceCredential(api, service)).rejects.toThrow(/Apps & connections/);
    await expect(getWorkspaceConnection(api, service)).resolves.toMatchObject({
      googleAuthorized: false,
      refreshFailed: true,
      actionPolicies: before?.actionPolicies,
    });
    fetchGoogle.mockResolvedValueOnce({
      response: Response.json({ access_token: "fresh" }),
      release: async () => {},
    });
    await expect(resolveWorkspaceCredential(api, service)).resolves.toMatchObject({
      accessToken: "fresh",
    });
    await expect(getWorkspaceConnection(api, service)).resolves.toEqual({
      ...before,
      updatedAt: expect.any(Number),
    });
  },
);

const callback = vi.hoisted(() =>
  vi.fn(async (): Promise<unknown> => ({ type: "authorization_code", code: "fixture" })),
);
// mock-isolation: no real browser, loopback listener or Google account.
vi.mock("openclaw/plugin-sdk/provider-auth-runtime", () => ({
  buildOAuthCallbackOriginResolver: () => () => true,
  generateOAuthState: () => "fixture-state",
  startProviderOAuthLoopbackCallbackServer: async () => ({
    redirectUrl: "http://127.0.0.1:12345/oauth2/callback",
    waitForCallback: callback,
    complete: async () => {},
  }),
}));

it("does not replace the Drive owner or policies when extra access is granted under a different email", async () => {
  const { api, namespaces } = workspaceStoreFixture();
  namespaces.set(
    "google-workspace-drive-oauth-account-v1",
    new Map([["primary", credential("drive", "first@example.test")]]),
  );
  await setWorkspaceActionPolicy(api, "drive", "trashFiles", "deny");
  const before = await getWorkspaceConnection(api, "drive");
  fetchGoogle
    .mockResolvedValueOnce({
      response: Response.json({ access_token: "new", refresh_token: "new" }),
      release: async () => {},
    })
    .mockResolvedValueOnce({
      response: Response.json({ email: "other@example.test", email_verified: true }),
      release: async () => {},
    });
  const owner = createWorkspaceOAuthOwner(api);
  const { flowId } = await owner.begin("drive");
  await vi.waitFor(() => expect(owner.status(flowId).state).not.toBe("pending"));
  expect(owner.status(flowId)).toMatchObject({
    state: "failed",
    error: expect.stringMatching(/same Google account/),
  });
  expect(await getWorkspaceConnection(api, "drive")).toEqual(before);
});

it("does not restore Gmail after disconnect during a refresh", async () => {
  const { api, namespaces } = workspaceStoreFixture();
  const store = api.runtime.state.openKeyedStoreV2({
    namespace: "gmail-oauth-account-v1",
    maxEntries: 32,
    overflowPolicy: "reject-new",
  });
  await store.register("first", {
    ...credential("drive", "first@example.test"),
    accountId: "first",
  });
  fetchGoogle.mockImplementationOnce(async () => {
    await store.clear();
    return { response: Response.json({ access_token: "fresh" }), release: async () => {} };
  });
  await expect(resolveGmailCredential(api, "first")).rejects.toThrow(/connection changed/);
  expect(namespaces.get("gmail-oauth-account-v1")?.size).toBe(0);
});

it("does not restore a disconnected Gmail account through an outstanding grant", async () => {
  const { api } = workspaceStoreFixture();
  const email = "demo@example.test";
  const key = createHash("sha256").update(email).digest("hex");
  const store = api.runtime.state.openKeyedStoreV2({
    namespace: "gmail-oauth-account-v1",
    maxEntries: 32,
    overflowPolicy: "reject-new",
  });
  await store.register(key, { ...credential("drive", email), accountId: key });
  fetchGoogle
    .mockResolvedValueOnce({
      response: Response.json({ access_token: "new", refresh_token: "new" }),
      release: async () => {},
    })
    .mockImplementationOnce(async () => {
      await store.clear();
      return { response: Response.json({ emailAddress: email }), release: async () => {} };
    });
  const owner = createGmailOAuthOwner(api);
  const { flowId } = await owner.begin({ accountId: key });
  await vi.waitFor(() => expect(owner.status(flowId).state).not.toBe("pending"));
  expect(await store.lookup(key)).toBeUndefined();
  expect(owner.status(flowId).state).toBe("failed");
});

it("reports a failed refresh only for the affected Gmail search and clears it on recovery", async () => {
  const { api, namespaces } = workspaceStoreFixture();
  namespaces.set(
    "gmail-oauth-account-v1",
    new Map(
      ["first", "second"].map((accountId) => [
        accountId,
        {
          ...credential("drive", accountId + "@example.test"),
          accountId,
          scopes: [...GMAIL_PERMISSION_SCOPES.read],
        },
      ]),
    ),
  );
  const registerTool = vi.spyOn(api, "registerTool");
  registerGmailTools(api);
  const factory = registerTool.mock.calls.find(
    ([, options]) => options?.name === "gmail_search",
  )?.[0];
  assert(factory && typeof factory !== "function" && "create" in factory);
  const tool = factory.create({ assertInvocationCurrent() {} });
  assert(tool && !Array.isArray(tool));
  const search = () => tool.execute("search", { account: "second", query: "newer_than:7d" });
  fetchGoogle.mockResolvedValueOnce({
    response: Response.json({ error: "invalid_grant" }, { status: 400 }),
    release: async () => {},
  });
  await expect(search()).rejects.toThrow(/400/);
  expect((await listGmailAccounts(api)).map((a) => a.refreshFailed)).toEqual([undefined, true]);
  fetchGoogle
    .mockResolvedValueOnce({
      response: Response.json({ access_token: "new" }),
      release: async () => {},
    })
    .mockResolvedValueOnce({ response: Response.json({ messages: [] }), release: async () => {} });
  await search();
  expect((await listGmailAccounts(api)).map((a) => a.refreshFailed)).toEqual([
    undefined,
    undefined,
  ]);
});

it("preserves the Google policy code without forwarding private callback details", async () => {
  const { api } = workspaceStoreFixture();
  callback.mockResolvedValueOnce({
    type: "oauth_error",
    error: "admin_policy_enforced",
    errorDescription: "private account details",
  });
  const owner = createWorkspaceOAuthOwner(api);
  const { flowId } = await owner.begin("sheets");
  await vi.waitFor(() => expect(owner.status(flowId).state).not.toBe("pending"));
  expect(owner.status(flowId)).toMatchObject({ state: "failed", error: "admin_policy_enforced" });
});
