import { expectDefined } from "@openclaw/normalization-core/expect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as nativeReader from "../agents/github-read-identity.js";
import {
  resolveManagedGitHubProfileDir,
  writeManagedGitHubProfileFiles,
} from "../agents/github-tool-identity.js";
import {
  clearRuntimeConfigSnapshot,
  setRuntimeConfigSnapshot,
} from "../config/runtime-snapshot.js";
import {
  createPluginRegistryFixture,
  registerVirtualTestPlugin,
} from "../plugin-sdk/plugin-test-contracts.js";
import type { OpenClawPluginDefinition } from "../plugins/types.js";
import { createDeferredCore } from "../shared/deferred.js";
import { disconnectUserGitHubConnectionSync } from "../state/user-github-connections.js";
import { updateUserGitHubConnection } from "../state/user-github-connections.test-support.js";
import { ensureProfileForEmail } from "../state/user-profiles.js";
import { loadBundledPluginFacade } from "../test-utils/bundled-plugin-public-surface.js";
import { createOpenClawTestState } from "../test-utils/openclaw-test-state.js";
import * as lifecycle from "./github-oauth-lifecycle.js";
import { prepareConnectedGitHubReader } from "./github-personal-reader.js";
import { createGatewayMethodRegistry } from "./methods/registry.js";
import { controlUiHandlers } from "./server-methods/control-ui.js";
import type { GatewayRequestHandlerOptions, RespondFn } from "./server-methods/types.js";
import { createContext } from "./server-plugin-in-process-dispatch.test-support.js";
import { dispatchProfile } from "./server/client-fixtures.test-support.js";
import {
  createDispatchTestHarness,
  createOperatorWsClient,
} from "./server/ws-connection/authenticated-request-dispatch.test-support.js";
import { resetTestPluginRegistry, setTestPluginRegistry } from "./test-helpers.plugin-registry.js";

const { default: github } = await loadBundledPluginFacade<{
  default: OpenClawPluginDefinition;
}>({ pluginId: "github", artifactBasename: "index.ts" });

let state: Awaited<ReturnType<typeof createOpenClawTestState>> | undefined;
beforeEach(async () => {
  state = await createOpenClawTestState({ scenario: "minimal" });
});
afterEach(async () => {
  vi.restoreAllMocks();
  resetTestPluginRegistry();
  clearRuntimeConfigSnapshot();
  vi.unstubAllGlobals();
  await state?.cleanup();
});

function fixture(method: "preview" | "detail", privateRepo = false) {
  const cfg = {
    agents: { entries: { main: {} } },
    gateway: { controlUi: { github: { token: "synthetic-preview-credential" } } },
  };
  setRuntimeConfigSnapshot(cfg);
  const { registry, config } = createPluginRegistryFixture();
  registerVirtualTestPlugin({
    registry,
    config,
    id: "github",
    name: "GitHub",
    contracts: {
      tools: ["github_read", "github_search"],
      gatewayMethodDispatch: ["authenticated-request"],
    },
    register: expectDefined(github.register, "GitHub registration"),
  });
  setTestPluginRegistry(registry.registry);
  const context = createContext();
  context.getRuntimeConfig = () => cfg;
  const hostMethod = method === "preview" ? "controlUi.githubPreview" : "controlUi.githubDetail";
  const handler = expectDefined(controlUiHandlers[hostMethod], "GitHub host reader");
  const readResponse = vi.fn<RespondFn>();
  const methods = createGatewayMethodRegistry(
    [
      ...registry.registry.gatewayMethodDescriptors,
      {
        name: hostMethod,
        owner: { kind: "core", area: "control-ui" },
        scope: "operator.read",
        profileAccess: "independent",
        handler: (options: GatewayRequestHandlerOptions) =>
          handler({
            ...options,
            respond: (...args) => {
              readResponse(...args);
              options.respond(...args);
            },
          }),
      },
    ],
    registry.registry,
  );
  context.getGatewayMethodRegistry = () => methods;
  const client = createOperatorWsClient({ scopes: ["operator.read"] });
  client.authenticatedUserProfile = dispatchProfile(
    ensureProfileForEmail("github-reader@example.test").id,
    { displayName: "GitHub reader" },
  );
  const harness = createDispatchTestHarness({ buildRequestContext: () => context });
  harness.clients.add(client);
  context.getClientConnIds = (filter) =>
    new Set(
      [...harness.clients]
        .filter((current) => !current.invalidated && (!filter || filter(current)))
        .map((current) => current.connId),
    );
  const entered = createDeferredCore();
  const release = createDeferredCore();
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (
      privateRepo &&
      new Headers(init?.headers).get("Authorization") !== "Bearer synthetic-personal-preview"
    ) {
      return Response.json({}, { status: 404 });
    }
    if (url.endsWith("/user")) {
      return Response.json({ id: 42, login: "viewer", avatar_url: null });
    }
    if (url.includes("/issues/")) {
      entered.resolve();
      await release.promise;
    }
    return new Response(
      JSON.stringify(
        url.includes("/issues/")
          ? {
              title: "Preview without reloading",
              body: "Public issue content",
              state: "open",
              comments: 0,
              repository_url: `https://api.github.com/repos/octocat/${method}`,
              created_at: "2026-09-21T12:00:00Z",
              updated_at: "2026-09-21T12:00:00Z",
              user: { login: "octocat" },
            }
          : { id: 123, private: privateRepo, visibility: privateRepo ? "private" : "public" },
      ),
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  const dispatch = () =>
    harness.dispatcher.dispatch(
      {
        type: "req",
        id: "github-read",
        method: `github.${method}`,
        params: {
          agentId: "main",
          url: `https://github.com/octocat/${method}/issues/1`,
          refresh: true,
        },
      },
      client,
    );
  return { context, fetchMock, client, harness, readResponse, entered, release, dispatch };
}

describe("registered GitHub readers", () => {
  async function connectViewer(f: ReturnType<typeof fixture>, expiresIn = 3600000) {
    const owner = expectDefined(f.client.authenticatedUserProfile, "viewer").profileId;
    const profileId = "ghp_33333333333333333333333333333333";
    await writeManagedGitHubProfileFiles(
      resolveManagedGitHubProfileDir({ agentId: "", scope: "personal", profileId }),
      { login: "viewer", token: "synthetic-personal-preview" },
    );
    updateUserGitHubConnection(
      owner,
      () => ({
        version: 1,
        generation: "d1b37521-a10c-482c-a1d9-ce1390ccbf89",
        selection: {
          kind: "connected",
          profileId,
          accountId: 42,
          login: "viewer",
          refreshToken: "synthetic-refresh",
          accessExpiresAtMs: Date.now() + expiresIn,
          refreshExpiresAtMs: Date.now() + 86400000,
          scopes: ["repo"],
        },
      }),
      () => {},
    );
    const refresh = vi
      .spyOn(lifecycle, "requestCurrentPersonalGitHubRefresh")
      .mockResolvedValue(undefined);
    return { owner, refresh };
  }
  it("uses only the verified viewer CLI after renewal leaves expired Personal credentials", async () => {
    const f = fixture("detail", false);
    const { owner } = await connectViewer(f, -1000);
    const native = vi
      .spyOn(nativeReader, "readNativeGitHubToken")
      .mockResolvedValue("synthetic-expired-fallback");
    await expect(prepareConnectedGitHubReader(owner, f.context, () => {})).rejects.toThrow(
      /unavailable/,
    );
    expect(native).not.toHaveBeenCalled();
    const reader = expectDefined(
      await prepareConnectedGitHubReader(owner, f.context, () => {}, new AbortController().signal),
      "viewer",
    );
    expect(native).toHaveBeenCalledWith({}, false, "github.com", "viewer");
    expect(reader.verifiedNative).toBe(true);
    disconnectUserGitHubConnectionSync(owner, () => {});
    expect(() => reader.assertSelected()).toThrow();
  });
  it("bounds rejected reads to one renewal of the original Personal account", async () => {
    const f = fixture("detail", true);
    const { owner, refresh } = await connectViewer(f);
    const reader = expectDefined(
      await prepareConnectedGitHubReader(owner, f.context, () => {}),
      "reader",
    );
    await reader.renewRejectedRead();
    expect(refresh).toHaveBeenLastCalledWith(
      owner,
      expect.objectContaining({
        profileId: "ghp_33333333333333333333333333333333",
        accessExpiresAtMs: expect.any(Number),
      }),
    );
    expect(await reader.renewRejectedRead()).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(2);
    disconnectUserGitHubConnectionSync(owner, () => {});
    await expect(reader.renewRejectedRead()).rejects.toThrow();
    expect(refresh).toHaveBeenCalledTimes(2);
  });
  it.each(["preview", "detail"] as const)(
    "uses only the signed-in viewer's existing personal connection for private %s",
    async (method) => {
      const f = fixture(method, true);
      const { owner, refresh } = await connectViewer(f);
      f.release.resolve();
      await f.dispatch();
      const response = await f.harness.awaitResponseFrame("github-read");
      expect(response.error).toBeUndefined();
      expect(refresh).toHaveBeenCalledWith(owner);
      expect(response.ok).toBe(true);
      expect(
        f.fetchMock.mock.calls.every(
          ([, init]) =>
            new Headers(init?.headers).get("Authorization") === "Bearer synthetic-personal-preview",
        ),
      ).toBe(true);
    },
  );

  it("discards an in-flight private preview after the Personal connection is removed", async () => {
    const f = fixture("preview", true);
    const { owner } = await connectViewer(f);
    const pending = f.dispatch();
    try {
      await Promise.race([
        f.entered.promise,
        pending.then(() => {
          throw new Error("preview did not reach GitHub");
        }),
      ]);
      disconnectUserGitHubConnectionSync(owner, () => {});
    } finally {
      f.release.resolve();
      await pending;
    }
    expect((await f.harness.awaitResponseFrame("github-read")).ok).toBe(false);
    expect(f.readResponse.mock.calls[0]?.[1]).toBeUndefined();
  });

  it("loads a preview through an identified operator's nested request", async () => {
    const f = fixture("preview");
    f.release.resolve();
    await f.dispatch();
    const response = await f.harness.awaitResponseFrame("github-read");
    expect(response.error).toBeUndefined();
    expect(response).toMatchObject({
      ok: true,
      payload: { title: "Preview without reloading" },
    });
  });

  it("does not deliver detail when the original operator is revoked during the read", async () => {
    const f = fixture("detail");
    const pending = f.dispatch();
    try {
      await Promise.race([
        f.entered.promise,
        pending.then(() => {
          throw new Error("GitHub read finished before reaching the upstream request");
        }),
      ]);
      f.client.invalidated = true;
      f.client.invalidatedReason = "device-token-revoked";
    } finally {
      f.release.resolve();
      await pending;
    }
    expect(f.readResponse).toHaveBeenCalledExactlyOnceWith(false, undefined, {
      code: "UNAVAILABLE",
      message: "GitHub request is no longer active. Try again.",
      retryable: false,
    });
    expect(f.harness.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: "github-read", ok: true }),
    );
    expect(f.harness.close).toHaveBeenCalledWith(4001, "client invalidated: device-token-revoked");
  });
});
