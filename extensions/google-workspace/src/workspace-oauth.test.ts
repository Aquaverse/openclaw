import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createGmailOAuthOwner, resolveGmailCredential } from "./oauth.js";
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

// mock-isolation: no real browser, loopback listener or Google account.
vi.mock("openclaw/plugin-sdk/provider-auth-runtime", () => ({
  buildOAuthCallbackOriginResolver: () => () => true,
  generateOAuthState: () => "fixture-state",
  startProviderOAuthLoopbackCallbackServer: async () => ({
    redirectUrl: "http://127.0.0.1:12345/oauth2/callback",
    waitForCallback: async () => ({ type: "authorization_code", code: "fixture" }),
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
