import { AgentHarnessPreflightError } from "openclaw/plugin-sdk/agent-harness-registration";
import { createDeferred } from "openclaw/plugin-sdk/extension-shared";
import { codexBuildSymbol } from "../build-state.js";
import {
  CODEX_APP_SERVER_INITIALIZE_TIMEOUT_MESSAGE,
  buildCodexAppServerInitializeTimeoutError,
  CodexAppServerStartupError,
  resolveCodexStartupTimeoutMs,
} from "./attempt-timeouts.js";
import {
  ensureCodexAppServerClientRuntime,
  hasCodexAppServerThreadOwnership,
} from "./client-runtime.js";
import {
  resolveRemainingAcquireTimeout,
  withCodexAppServerAcquireDeadline,
} from "./client-startup-retry.js";
import type { CodexAppServerClient } from "./client.js";
import { resolveCodexAppServerRequestTimeoutMs } from "./config-runtime.js";
import type { CodexDesktopGeneration } from "./desktop-generation-owner.js";
import { isCodexAppServerProxyLaunch } from "./launch-args.js";
import { nativeHookRelayUnregisterQueue } from "./native-hook-relay-state.js";
import { isCodexResponsesOAuth } from "./responses-oauth.js";
import { createSharedCodexAppServerClientKeyResolver } from "./shared-client-key.js";
import {
  isSharedCodexFallbackJoinError,
  retainSharedClientEntry,
  releaseSharedClientEntry,
  refreshSharedClientIdleRetirement,
  createCodexAppServerStartupLifetime,
  getCurrentSharedClientEntry,
  getOrCreateSharedClientEntry,
  getSharedCodexAppServerClientState,
  ownCodexStartup,
  trackIsolatedCodexAppServerClient,
  rekeySharedClientEntry,
  type SharedCodexAppServerClientEntry,
  type SharedCodexAppServerClientStartup,
} from "./shared-client-lifecycle.js";
import type {
  CodexAppServerClientOptions,
  CodexAppServerClientFactory,
} from "./shared-client-options.js";
import {
  type CodexAppServerClientStartupOptions,
  prepareCodexAppServerClient,
  startInitializedCodexAppServerClient,
} from "./shared-client-startup.js";
import {
  resolveCodexAppServerSpawnIdentity,
  type CodexAppServerClientProcessIdentity,
} from "./spawn-identity.js";
import { acquireSubscriptionClient } from "./subscription-catalog.js";
import { CodexAdoptedThreadActiveError } from "./thread-lifecycle-errors.js";

export { prepareCodexAppServerClient };
export {
  clearSharedCodexAppServerClientIfCurrentAndUnclaimed,
  retireSharedCodexAppServerClientIfCurrent,
  retainSharedCodexAppServerClientByInstanceId,
} from "./shared-client-lifecycle.js";
// Keep disposal preloaded and build-scoped: shutdown must close the old clients
// even if another module copy has loaded replacement code.
const SHARED_CODEX_APP_SERVER_CLIENT_DISPOSER = codexBuildSymbol(
  "openclaw.codexAppServerClientDisposer",
);

/** Reads the exact successful spawn selection plus its initialized runtime identity. */
export function readCodexAppServerClientProcessIdentity(
  client: CodexAppServerClient,
): CodexAppServerClientProcessIdentity | undefined {
  const metadata = getSharedCodexAppServerClientState().startMetadata.get(client);
  if (!metadata) {
    return undefined;
  }
  const runtimeIdentity = client.getRuntimeIdentity();
  return {
    clientId: client.getInstanceId(),
    ...resolveCodexAppServerSpawnIdentity(metadata.startOptions, metadata.nativeCommand),
    ...(runtimeIdentity?.serverVersion ? { serverVersion: runtimeIdentity.serverVersion } : {}),
    ...(runtimeIdentity?.userAgent ? { userAgent: runtimeIdentity.userAgent } : {}),
  };
}

export function readCodexAppServerClientDesktopGenerationFingerprint(
  client: CodexAppServerClient,
): string | undefined {
  return readCodexAppServerClientDesktopGeneration(client)?.fingerprint;
}

export function readCodexAppServerClientDesktopGeneration(
  client: CodexAppServerClient,
): CodexDesktopGeneration | undefined {
  return getSharedCodexAppServerClientState().startMetadata.get(client)?.desktopGeneration;
}

export type {
  CodexAppServerClientOptions,
  CodexAppServerClientFactory,
} from "./shared-client-options.js";

/** Gets or starts a shared Codex app-server client without retaining a lease. */
export function getSharedCodexAppServerClient(
  options?: CodexAppServerClientOptions,
): Promise<CodexAppServerClient> {
  return acquireSharedCodexAppServerClient(options);
}

/** Gets or starts a shared Codex app-server client and records a release lease. */
export function getLeasedSharedCodexAppServerClient(
  options?: CodexAppServerClientOptions,
): Promise<CodexAppServerClient> {
  return acquireSharedCodexAppServerClient(options, true);
}

export function releaseLeasedSharedCodexAppServerClient(client: CodexAppServerClient): boolean {
  const entry = getSharedCodexAppServerClientState().entriesByClient.get(client);
  if (!entry || entry.anonymousLeases === 0) {
    return false;
  }
  entry.anonymousLeases -= 1;
  releaseSharedClientEntry(entry, "activeLeases");
  return true;
}

/** Probe-call ownership decides cleanup; an isolated process can still be borrowed. */
export async function releaseCodexProbeClient(
  client: CodexAppServerClient,
  factory: CodexAppServerClientFactory,
  callerOwned = factory === createIsolatedCodexAppServerClient,
): Promise<void> {
  if (callerOwned) {
    await client.closeAndWait();
  } else {
    releaseLeasedSharedCodexAppServerClient(client);
  }
}

/** Mutable ownership token for one shared-client lease across client replacement. */
export type CodexAppServerClientLease = { client?: CodexAppServerClient };

/** Releases the currently owned client exactly once. */
export function releaseCodexAppServerClientLease(lease: CodexAppServerClientLease): boolean {
  const client = lease.client;
  lease.client = undefined;
  return client ? releaseLeasedSharedCodexAppServerClient(client) : false;
}

export type CodexAppServerLeasedRequestOptions = {
  timeoutMs: number;
  signal?: AbortSignal;
  assertCurrent?: () => void;
  withCurrent?: (write: () => void) => Promise<void>;
};

/** Shares a deadline and caller authority across one operation's requests. */
export async function withCodexAppServerClientRequestScope<T>(params: {
  lease: CodexAppServerClientLease;
  options?: CodexAppServerClientOptions;
  signal?: AbortSignal;
  run: (
    client: CodexAppServerClient,
    requestOptions: () => CodexAppServerLeasedRequestOptions,
  ) => Promise<T>;
}): Promise<T> {
  const client = params.lease.client;
  if (!client) {
    throw new Error("Codex app-server request scope requires an active client lease");
  }
  const timeoutMs = params.options?.timeoutMs ?? 60_000;
  const deadline = performance.now() + timeoutMs;
  const signal = params.signal ?? params.options?.abandonSignal;
  const assertCurrent = params.options?.assertCurrent;
  const assertCurrentAsync = params.options?.assertCurrentAsync;
  const withCurrent = assertCurrentAsync
    ? async (write: () => void) => {
        await assertCurrentAsync();
        assertCurrent?.();
        write();
      }
    : undefined;
  const requestOptions = () => {
    if (signal?.aborted) {
      throw new CodexAppServerStartupError("aborted", "Codex app-server request aborted");
    }
    const remainingTimeoutMs = deadline - performance.now();
    if (remainingTimeoutMs <= 0) {
      throw new CodexAppServerStartupError("timed_out", "Codex app-server request timed out");
    }
    return {
      timeoutMs: remainingTimeoutMs,
      ...(signal ? { signal } : {}),
      ...(assertCurrent ? { assertCurrent } : {}),
      ...(withCurrent ? { withCurrent } : {}),
    };
  };
  requestOptions();
  return await params.run(client, requestOptions);
}

async function acquireSharedCodexAppServerClient(
  options?: CodexAppServerClientOptions,
  leased = false,
): Promise<CodexAppServerClient> {
  const timeoutMs = options?.timeoutMs ?? 0;
  const state = getSharedCodexAppServerClientState();
  const { context, lifetime, abandonSignal, startedAt, assertCurrent } =
    await prepareCodexAppServerClient(options);
  assertCurrent();
  const { usesNativeAuth, ...startContext } = context;
  const {
    agentDir,
    authProfileId,
    authProfileStore,
    preparedAuth,
    authRequirement,
    startOptions,
    desktopGeneration,
  } = startContext;
  const remainingTimeoutMs = resolveRemainingAcquireTimeout(timeoutMs, startedAt);
  const runtimeArtifactMode =
    options?.runtimeArtifactMode ?? (options?.expectedRuntimeArtifact ? "capture" : undefined);
  const keyFor = createSharedCodexAppServerClientKeyResolver({
    startOptions,
    agentDir,
    authProfileId,
    authBindingFingerprint: options?.authBindingFingerprint,
    preparedAuth,
    authRequirement,
    usesNativeAuth,
    desktopGeneration,
    runtimeArtifactMode,
    expectedRuntimeArtifact: options?.expectedRuntimeArtifact,
  });
  const key = keyFor(startOptions);
  const entry = getOrCreateSharedClientEntry(state, key);
  entry.closeWhenIdle = false;
  const releasePendingAcquire = retainSharedClientEntry(entry, "pendingAcquires");
  const startedCallback = options?.onStartedClient;
  if (startedCallback) {
    entry.onStartedClientCallbacks.add(startedCallback);
    if (entry.client) {
      startedCallback(entry.client);
    }
  }
  const stopStartedClientNotifications = () => {
    if (startedCallback) {
      entry.onStartedClientCallbacks.delete(startedCallback);
    }
  };
  const startup =
    entry.startup ??
    (entry.startup = createSharedCodexAppServerClientStartup({
      ...startContext,
      lifetime,
      entry,
      onManagedFallback: (fallback) => rekeySharedClientEntry(entry, keyFor(fallback)),
      authProfileId: usesNativeAuth || preparedAuth?.kind === "api-key" ? null : authProfileId,
      runtimeArtifactMode,
      expectedRuntimeArtifact: options?.expectedRuntimeArtifact,
      timeoutMs: resolveCodexStartupTimeoutMs({
        requestTimeoutMs: resolveCodexAppServerRequestTimeoutMs(options?.pluginConfig),
      }),
      config: options?.config,
    }));
  try {
    await withCodexAppServerAcquireDeadline(
      remainingTimeoutMs,
      startup.initialized,
      abandonSignal,
      CODEX_APP_SERVER_INITIALIZE_TIMEOUT_MESSAGE,
      () => buildCodexAppServerInitializeTimeoutError(entry.client),
    );
    const client = await withCodexAppServerAcquireDeadline(
      resolveRemainingAcquireTimeout(timeoutMs, startedAt),
      startup.ready,
      abandonSignal,
      "codex app-server authentication timed out",
    );
    // Later leases of the same keyed client may carry fresher config; the
    // runtime install itself stays one-per-physical-client.
    ensureCodexAppServerClientRuntime(client, {
      agentDir,
      authProfileId: usesNativeAuth ? undefined : authProfileId,
      ...(authProfileStore ? { authProfileStore } : {}),
      authMode:
        preparedAuth?.kind === "api-key" || isCodexResponsesOAuth(preparedAuth)
          ? "prepared-api-key"
          : "profile",
      config: options?.config,
    });
    if (leased) {
      entry.anonymousLeases += 1;
      entry.activeLeases += 1;
      if (
        options?.executionModel &&
        preparedAuth?.kind === "profile" &&
        preparedAuth.snapshot.loginParams.type === "chatgptAuthTokens"
      ) {
        return await acquireSubscriptionClient(
          client,
          {
            ...options,
            preparedAuth,
            agentDir,
            authProfileId: undefined,
            executionModel: undefined,
          },
          options.executionModel,
          getLeasedSharedCodexAppServerClient,
          releaseLeasedSharedCodexAppServerClient,
        );
      }
    }
    return client;
  } catch (error) {
    if (isSharedCodexFallbackJoinError(error)) {
      return acquireSharedCodexAppServerClient(
        { ...options, timeoutMs: resolveRemainingAcquireTimeout(timeoutMs, startedAt) },
        leased,
      );
    }
    throw error;
  } finally {
    stopStartedClientNotifications();
    releasePendingAcquire();
  }
}

function createSharedCodexAppServerClientStartup(
  params: CodexAppServerClientStartupOptions & {
    entry: SharedCodexAppServerClientEntry;
  },
): SharedCodexAppServerClientStartup {
  const initialized = createDeferred<void>();
  const ready = ownCodexStartup(
    params.lifetime,
    startInitializedCodexAppServerClient({
      ...params,
      onStartedClient: (startedClient) => {
        const state = getSharedCodexAppServerClientState();
        // Rejected candidates must never retain a reverse path to their replacement.
        if (params.entry.client) {
          state.entriesByClient.delete(params.entry.client);
        }
        params.entry.client = startedClient;
        state.entriesByClient.set(startedClient, params.entry);
        // Graceful retirement detaches active clients from the acquisition map,
        // so generation fencing tracks physical lifetime until transport exit.
        state.liveClients.add(startedClient);
        startedClient.addTransportExitHandler((exitedClient) => {
          state.liveClients.delete(exitedClient);
        });
        for (const callback of params.entry.onStartedClientCallbacks) {
          callback(startedClient);
        }
      },
      onInitializedClient: () => initialized.resolve(),
    }).then(
      (client) => {
        const state = getSharedCodexAppServerClientState();
        params.entry.client = client;
        params.entry.ready = true;
        params.entry.hasOwnedThreads = () => hasCodexAppServerThreadOwnership(client);
        // Unsupported managed candidates close before fallback starts. Only the
        // ready client's closure may remove the shared acquisition entry.
        client.addCloseHandler((closedClient) => {
          clearTimeout(params.entry.idleTimer);
          params.entry.idleTimer = undefined;
          const entry = getCurrentSharedClientEntry(closedClient);
          if (entry) {
            state.clients.delete(entry.key);
          }
        });
        refreshSharedClientIdleRetirement(client);
        return client;
      },
      (error: unknown) => {
        const state = getSharedCodexAppServerClientState();
        if (state.clients.get(params.entry.key) === params.entry) {
          state.clients.delete(params.entry.key);
        }
        initialized.reject(error);
        throw error;
      },
    ),
  );
  // Callers observe pre-initialize failures through the phase promise first.
  void initialized.promise.catch(() => undefined);
  void ready.catch(() => undefined);
  return { initialized: initialized.promise, ready };
}

/** Starts a caller-owned client; its assertion never binds ordinary shared-client leases. */
export async function createIsolatedCodexAppServerClient(
  options?: CodexAppServerClientOptions,
): Promise<CodexAppServerClient> {
  await options?.assertCurrentAsync?.();
  options?.assertCurrent?.();
  const { context, lifetime, abandonSignal, startedAt, assertCurrent } =
    await prepareCodexAppServerClient(options);
  assertCurrent();
  const timeoutMs = options?.timeoutMs ?? 0;
  const { usesNativeAuth, ...startContext } = context;
  return await ownCodexStartup(
    lifetime,
    startInitializedCodexAppServerClient({
      ...startContext,
      lifetime,
      authProfileId:
        usesNativeAuth || context.preparedAuth?.kind === "api-key" ? null : context.authProfileId,
      runtimeArtifactMode:
        options?.runtimeArtifactMode ?? (options?.expectedRuntimeArtifact ? "capture" : undefined),
      expectedRuntimeArtifact: options?.expectedRuntimeArtifact,
      config: options?.config,
      timeoutMs: resolveRemainingAcquireTimeout(timeoutMs, startedAt),
      abandonSignal,
      assertCurrent: options?.assertCurrent,
      assertCurrentAsync: options?.assertCurrentAsync,
      onStartedClient: (client) => {
        trackIsolatedCodexAppServerClient(client);
        options?.onStartedClient?.(client);
      },
    }),
  );
}

function detachCurrentSharedClient(
  client: CodexAppServerClient | undefined,
): client is CodexAppServerClient {
  const entry = client && getCurrentSharedClientEntry(client);
  return Boolean(entry && getSharedCodexAppServerClientState().clients.delete(entry.key));
}

/** Captures the physical client lifetime for passive catalog reads. */
export function captureSharedCodexAppServerCatalogLifetime(
  client: CodexAppServerClient,
): () => boolean {
  const isCurrent = captureSharedClientRegistration(client);
  const revision = client.getModelCatalogRevision();
  return () => isCurrent() && client.getModelCatalogRevision() === revision;
}

/** Registration ends on retirement even when sibling leases keep the process alive. */
export function captureSharedClientRegistration(client: CodexAppServerClient): () => boolean {
  const state = getSharedCodexAppServerClientState();
  const entry = getCurrentSharedClientEntry(client);
  return () =>
    entry !== undefined &&
    state.clients.get(entry.key) === entry &&
    entry.client === client &&
    !entry.closeWhenIdle &&
    !client.getCloseError();
}

export function retainSharedCodexAppServerClientIfCurrent(
  client: CodexAppServerClient | undefined,
): (() => void) | undefined {
  const entry = getCurrentSharedClientEntry(client);
  return entry ? retainSharedClientEntry(entry) : undefined;
}

/** Captures physical ownership, independently of unrelated thread and reader leases. */
export function captureCodexAppServerClientLifetime(
  client: CodexAppServerClient,
  requiredOwnership: "connection" | "thread-configuration" | "native-process",
): () => void {
  const state = getSharedCodexAppServerClientState();
  // Manual adoption requires a local process. Ordinary configuration refresh can
  // use any owned connection; its caller separately verifies native thread unload.
  const start = state.startMetadata.get(client)?.startOptions;
  if (
    requiredOwnership === "native-process" &&
    (start?.transport !== "stdio" || isCodexAppServerProxyLaunch(start.args))
  ) {
    throw new AgentHarnessPreflightError(
      "Codex manual thread adoption requires an OpenClaw-managed local stdio process, not an external socket or app-server proxy. No turn was sent; reconnect through managed local stdio before continuing.",
    );
  }
  const isolated = state.isolatedClients.has(client);
  const isCurrent = isolated
    ? () => state.isolatedClients.has(client) && !client.getCloseError()
    : captureSharedClientRegistration(client);
  const assertCurrent = () => {
    if (!isCurrent()) {
      throw new CodexAdoptedThreadActiveError(
        "Codex app-server connection changed during thread preparation; reconnect before continuing",
      );
    }
  };
  assertCurrent();
  return assertCurrent;
}

export async function clearSharedCodexAppServerClientIfCurrentAndWait(
  client: CodexAppServerClient | undefined,
  options?: Parameters<CodexAppServerClient["closeAndWait"]>[0],
): Promise<boolean> {
  if (!detachCurrentSharedClient(client)) {
    return false;
  }
  await client.closeAndWait(options);
  return true;
}

export async function clearSharedCodexAppServerClientAndWait(
  options?: Parameters<CodexAppServerClient["closeAndWait"]>[0],
): Promise<void> {
  const state = getSharedCodexAppServerClientState();
  const lifetime = state.startup;
  lifetime.controller.abort();
  state.clients.clear();
  const closing = Promise.all(
    [...state.liveClients].map((client) => ownCodexStartup(lifetime, client.closeAndWait(options))),
  );
  void closing.catch(() => undefined);
  // Startup can add a late-registration close after its acquire is aborted.
  // Drain the producers as well as their published transports before reopening admission.
  try {
    while (lifetime.pending.size > 0) {
      await Promise.allSettled(lifetime.pending);
    }
    await closing;
    await nativeHookRelayUnregisterQueue.flush();
  } finally {
    if (state.startup === lifetime) {
      state.startup = createCodexAppServerStartupLifetime();
    }
  }
}

(
  globalThis as typeof globalThis & {
    [SHARED_CODEX_APP_SERVER_CLIENT_DISPOSER]?: () => Promise<void>;
  }
)[SHARED_CODEX_APP_SERVER_CLIENT_DISPOSER] = clearSharedCodexAppServerClientAndWait;

/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
