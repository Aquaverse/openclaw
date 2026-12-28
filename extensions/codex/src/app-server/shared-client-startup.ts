import {
  AgentHarnessPreflightError,
  resolveDefaultAgentDir,
} from "openclaw/plugin-sdk/agent-harness-registration";
import type { AgentHarnessRuntimeArtifactBinding } from "openclaw/plugin-sdk/agent-harness-runtime";
import { observeCodexCatalogClient } from "../session-catalog-events.js";
import {
  CODEX_APP_SERVER_INITIALIZE_TIMEOUT_MESSAGE,
  buildCodexAppServerInitializeTimeoutError,
  CodexAppServerStartupError,
} from "./attempt-timeouts.js";
import {
  applyCodexAppServerAuthProfile,
  bridgeCodexAppServerStartOptions,
  resolveCodexAppServerPreparedAuthProfileSnapshot,
} from "./auth-bridge.js";
import {
  CodexAppServerAuthProfileUnavailableError,
  formatCodexAuthProfileUnavailableMessage,
} from "./auth-profile-recovery.js";
import {
  resolveCodexAppServerAuthProfileIdForAgent,
  resolveCodexAppServerAuthProfileStore,
} from "./auth-profile.js";
import type * as codexAuth from "./auth-types.js";
import {
  ensureCodexAppServerClientRuntime,
  recordCodexAppServerAuthHandoff,
} from "./client-runtime.js";
import {
  resolveRemainingAcquireTimeout,
  withCodexWebSocketOpenRetry,
  withCodexAppServerAcquireDeadline,
} from "./client-startup-retry.js";
import { CodexAppServerClient, isUnsupportedCodexAppServerVersionError } from "./client.js";
import { reconcileCodexComputerUseStartArtifacts } from "./computer-use-artifacts.js";
import type { CodexAppServerStartOptions } from "./config-contracts.js";
import {
  resolveCodexAppServerRuntimeOptions,
  resolveCodexAppServerStartOptionsForAgent,
} from "./config-runtime.js";
import { waitForCodexDesktopGeneration } from "./desktop-generation.js";
import { ownCodexInferenceClient } from "./inference-routing.js";
import { isCodexAppServerProxyLaunch } from "./launch-args.js";
import {
  isManagedCodexDesktopCommand,
  assertInstalledCodexAppServerVersion,
  INSTALLED_CODEX_START_TIMEOUT_MS,
  readInstalledCodexAppServerStatus,
  rejectInstalledCodexAppServer,
  resolveManagedCodexAppServerStartOptions,
  resolveManagedCodexNativeCommand,
} from "./managed-binary.js";
import {
  isCodexComputerUseCandidateArtifactsUnavailableError,
  resolveManagedFallbackStartOptions,
} from "./managed-fallback.js";
import { createCodexResponsesOAuth, isCodexResponsesOAuth } from "./responses-oauth.js";
import {
  SharedCodexFallbackJoinError,
  refreshSharedClientIdleRetirement,
  getSharedCodexAppServerClientState,
  ownCodexStartup,
  retireSharedCodexAppServerClientIfCurrent,
  type CodexAppServerStartupLifetime,
} from "./shared-client-lifecycle.js";
import type { CodexAppServerClientOptions } from "./shared-client-options.js";
import * as codexStartup from "./shared-client-start-policy.js";
import { resolveCodexAppServerSpawnIdentity } from "./spawn-identity.js";

export type CodexAppServerClientStartupOptions = Omit<
  Awaited<ReturnType<typeof resolveCodexAppServerClientStartContext>>,
  "usesNativeAuth" | "authProfileId"
> &
  Pick<
    CodexAppServerClientOptions,
    | "runtimeArtifactMode"
    | "expectedRuntimeArtifact"
    | "config"
    | "timeoutMs"
    | "abandonSignal"
    | "onStartedClient"
    | "assertCurrent"
    | "assertCurrentAsync"
  > & {
    lifetime: CodexAppServerStartupLifetime;
    authProfileId: string | null | undefined;
    onInitializedClient?: () => void;
    /** False asks this acquisition to join an already owned fallback startup. */
    onManagedFallback?: (startOptions: CodexAppServerStartOptions) => boolean;
  };

export async function prepareCodexAppServerClient(options?: CodexAppServerClientOptions) {
  const lifetime = getSharedCodexAppServerClientState().startup;
  const abandonSignal = options?.abandonSignal
    ? AbortSignal.any([lifetime.controller.signal, options.abandonSignal])
    : lifetime.controller.signal;
  const assertCurrent = () => {
    if (abandonSignal.aborted) {
      throw new CodexAppServerStartupError("aborted", "codex app-server initialize aborted");
    }
  };
  assertCurrent();
  const startedAt = performance.now();
  const context = await withCodexAppServerAcquireDeadline(
    options?.timeoutMs ?? 0,
    ownCodexStartup(lifetime, resolveCodexAppServerClientStartContext(options, startedAt)),
    abandonSignal,
  );
  return { context, lifetime, abandonSignal, startedAt, assertCurrent };
}

async function resolveCodexAppServerClientStartContext(
  options: CodexAppServerClientOptions | undefined,
  startedAt: number,
) {
  const requestedStartOptions =
    options?.startOptions ??
    resolveCodexAppServerRuntimeOptions({ pluginConfig: options?.pluginConfig }).start;
  const agentDir =
    options?.agentDir ??
    (requestedStartOptions.homeScope === "user"
      ? undefined
      : resolveDefaultAgentDir(options?.config ?? {}));
  const desktopGeneration = codexStartup.shouldTrackDesktopGeneration(
    requestedStartOptions,
    options?.pluginConfig,
  )
    ? await waitForCodexDesktopGeneration()
    : undefined;
  const preparedAuth = options?.preparedAuth;
  const preparedApiKey = preparedAuth?.kind === "api-key" ? preparedAuth.apiKey.trim() : undefined;
  if (preparedAuth && options?.authProfileId !== undefined) {
    throw new Error("Prepared Codex auth cannot also select a legacy auth profile.");
  }
  if (preparedAuth?.kind === "profile" && !preparedAuth.store.profiles[preparedAuth.profileId]) {
    throw new CodexAppServerAuthProfileUnavailableError(
      formatCodexAuthProfileUnavailableMessage(preparedAuth.profileId),
    );
  }
  if (preparedAuth?.kind === "api-key" && !preparedApiKey) {
    throw new Error("Prepared Codex API-key auth is missing its resolved key.");
  }
  if (preparedAuth && requestedStartOptions.homeScope === "user") {
    // Backstop for the auth-bridge handoff: an app-server on the operator's native
    // home persists api-key logins into CODEX_HOME/auth.json and replaces the live
    // ChatGPT account for token logins, so prepared auth must never reach it.
    throw new Error("Prepared Codex auth requires an isolated app-server home.");
  }
  const preparedAuthRequirement =
    preparedAuth &&
    (preparedAuth.kind === "api-key" || isCodexResponsesOAuth(preparedAuth)
      ? "api-key"
      : "subscription");
  if (
    options?.authRequirement &&
    preparedAuthRequirement &&
    options.authRequirement !== preparedAuthRequirement
  ) {
    throw new Error("Prepared Codex auth does not satisfy the requested auth requirement.");
  }
  let authRequirement = options?.authRequirement ?? preparedAuthRequirement;
  const usesNativeAuth =
    !preparedAuth &&
    (options?.authProfileId === null || requestedStartOptions.homeScope === "user");
  const requestedAuthProfileId =
    preparedAuth?.kind === "profile"
      ? preparedAuth.profileId
      : (options?.authProfileId ?? undefined);
  const authProfileStore =
    preparedAuth?.kind === "profile"
      ? preparedAuth.store
      : !usesNativeAuth && preparedAuth?.kind !== "api-key"
        ? await resolveCodexAppServerAuthProfileStore({
            agentDir,
            authProfileId: requestedAuthProfileId,
            authProfileStore: options?.authProfileStore,
            config: options?.config,
          })
        : options?.authProfileStore;
  const authProfileId =
    preparedAuth?.kind === "profile"
      ? preparedAuth.profileId
      : usesNativeAuth || preparedAuth?.kind === "api-key"
        ? undefined
        : await resolveCodexAppServerAuthProfileIdForAgent({
            authProfileId: requestedAuthProfileId,
            agentDir,
            config: options?.config,
            ...(authProfileStore ? { authProfileStore } : {}),
          });
  // Resolve the selected profile once: the keyed process must log in with the
  // same account material, including ordinary catalog callers without prepared auth.
  const preparedAuthProfileSnapshot =
    !usesNativeAuth && authProfileId
      ? ((preparedAuth?.kind === "profile" ? preparedAuth.snapshot : undefined) ??
        (await resolveCodexAppServerPreparedAuthProfileSnapshot({
          authProfileId,
          authProfileStore,
          agentDir,
          config: options?.config,
        })))
      : undefined;
  if (preparedAuth?.kind === "profile" && !preparedAuthProfileSnapshot) {
    throw new CodexAppServerAuthProfileUnavailableError(
      `Prepared Codex auth profile "${preparedAuth.profileId}" is unusable. Repair or replace the selected OpenAI profile, then retry.`,
    );
  }
  const resolvedPreparedAuth: codexAuth.CodexAppServerResolvedPreparedAuth | undefined =
    preparedAuth?.kind === "api-key"
      ? { kind: "api-key", apiKey: preparedApiKey as string }
      : preparedAuthProfileSnapshot && authProfileId && authProfileStore
        ? {
            kind: "profile",
            profileId: authProfileId,
            store: authProfileStore,
            snapshot: preparedAuthProfileSnapshot,
          }
        : undefined;
  if (isCodexResponsesOAuth(resolvedPreparedAuth)) {
    if (authRequirement && authRequirement !== "api-key") {
      throw new Error("ChatGPT subscription sharing requires the public OpenAI API route.");
    }
    authRequirement = "api-key";
  }
  const agentStartOptions = resolveCodexAppServerStartOptionsForAgent({
    startOptions: requestedStartOptions,
    agentDir,
  });
  const remainingMs = resolveRemainingAcquireTimeout(options?.timeoutMs ?? 0, startedAt);
  const managedStartOptions = await resolveManagedCodexAppServerStartOptions(agentStartOptions, {
    selectionTimeoutMs: remainingMs > 0 ? remainingMs / 2 : undefined,
  });
  // Preserve ordinary profile environment policy; only explicitly prepared
  // handoffs clear all inherited auth variables before spawning.
  const startOptions = await bridgeCodexAppServerStartOptions({
    startOptions: managedStartOptions,
    agentId: options?.agentId,
    agentDir,
    authProfileId: usesNativeAuth || preparedAuth?.kind === "api-key" ? null : authProfileId,
    ...((preparedAuth || isCodexResponsesOAuth(resolvedPreparedAuth)) && resolvedPreparedAuth
      ? { preparedAuth: resolvedPreparedAuth }
      : {}),
    authRequirement,
    config: options?.config,
    ...(authProfileStore ? { authProfileStore } : {}),
  });
  return {
    agentDir,
    usesNativeAuth,
    authProfileId,
    authProfileStore,
    requestedStartOptions,
    preparedAuth: resolvedPreparedAuth,
    authRequirement,
    startOptions,
    ...(options?.pluginConfig !== undefined ? { pluginConfig: options.pluginConfig } : {}),
    ...(desktopGeneration ? { desktopGeneration } : {}),
  };
}

export function startInitializedCodexAppServerClient(params: CodexAppServerClientStartupOptions) {
  return withCodexWebSocketOpenRetry({
    timeoutMs: params.timeoutMs ?? 0,
    signal: params.abandonSignal ?? params.lifetime.controller.signal,
    start: (timeoutMs) => startInitializedCodexAppServerClientOnce({ ...params, timeoutMs }),
  });
}

async function startInitializedCodexAppServerClientOnce(
  params: CodexAppServerClientStartupOptions,
): Promise<CodexAppServerClient> {
  const acquireStartedAt = performance.now();
  const timeoutMs = params.timeoutMs ?? 0;
  const abandonSignal = params.abandonSignal ?? params.lifetime.controller.signal;
  const waitForStartup = <T>(
    operation: () => Promise<T>,
    timeoutErrorFactory?: () => CodexAppServerStartupError,
    candidateLimitMs?: number,
  ) => {
    if (abandonSignal.aborted) {
      throw new CodexAppServerStartupError("aborted", "codex app-server initialize aborted");
    }
    const remainingMs = resolveRemainingAcquireTimeout(timeoutMs, acquireStartedAt);
    return withCodexAppServerAcquireDeadline(
      candidateLimitMs === undefined
        ? remainingMs
        : remainingMs > 0
          ? Math.min(remainingMs / 2, candidateLimitMs)
          : candidateLimitMs,
      ownCodexStartup(params.lifetime, operation()),
      abandonSignal,
      CODEX_APP_SERVER_INITIALIZE_TIMEOUT_MESSAGE,
      timeoutErrorFactory,
    );
  };
  const startOptionsCandidates = resolveManagedFallbackStartOptions(params.startOptions);
  // A selected installed Codex that cannot start or reports another version
  // yields to the bundled package here, before any thread or turn exists.
  const yieldInstalledCodex = (index: number, command: string, error: unknown) => {
    if (
      params.startOptions.commandSource !== "resolved-managed" ||
      index + 1 >= startOptionsCandidates.length ||
      readInstalledCodexAppServerStatus(command) === undefined ||
      abandonSignal.aborted
    ) {
      return false;
    }
    try {
      params.assertCurrent?.();
    } catch {
      return false;
    }
    // Publish fallback ownership before rejection makes fresh callers resolve
    // the bundled command. A prior owner is joined through a fresh acquisition.
    const ownsFallback = params.onManagedFallback?.(startOptionsCandidates[index + 1]!) ?? true;
    rejectInstalledCodexAppServer(command, error);
    if (!ownsFallback) {
      throw new SharedCodexFallbackJoinError();
    }
    return true;
  };
  for (const [index, startOptions] of startOptionsCandidates.entries()) {
    params.assertCurrent?.();
    const desktopCommand = isManagedCodexDesktopCommand(startOptions.command);
    const desktopGeneration =
      params.desktopGeneration ??
      (desktopCommand ? await waitForStartup(waitForCodexDesktopGeneration) : undefined);
    const assertStartupCurrent = () => {
      params.assertCurrent?.();
      if (abandonSignal.aborted) {
        throw new CodexAppServerStartupError("aborted", "codex app-server initialize aborted");
      }
      resolveRemainingAcquireTimeout(timeoutMs, acquireStartedAt);
    };
    const ownsIsolatedCodexHome =
      params.requestedStartOptions.homeScope !== "user" &&
      !params.requestedStartOptions.env?.CODEX_HOME?.trim();
    try {
      // Desktop updates during startup are best effort; the next acquisition
      // observes the new fingerprint without draining unrelated active turns.
      await waitForStartup(() =>
        reconcileCodexComputerUseStartArtifacts({
          startOptions,
          agentDir: params.agentDir,
          pluginConfig: params.pluginConfig,
          ...(desktopGeneration ? { desktopGeneration } : {}),
          assertCurrent: assertStartupCurrent,
          ownsIsolatedCodexHome,
        }),
      );
    } catch (error) {
      if (isCodexComputerUseCandidateArtifactsUnavailableError(error)) {
        if (index + 1 < startOptionsCandidates.length) {
          continue;
        }
        throw new AgentHarnessPreflightError(
          "Codex Computer Use artifacts are unavailable from the installed desktop apps.",
          { cause: error, scope: "harness" },
        );
      }
      throw error;
    }
    const runtimeArtifactModule = params.runtimeArtifactMode
      ? await waitForStartup(codexStartup.loadRuntimeArtifact)
      : undefined;
    const runtimeArtifactBeforeStart = runtimeArtifactModule
      ? await waitForStartup(() =>
          runtimeArtifactModule.captureCodexAppServerRuntimeArtifactBeforeStart({
            startOptions,
            spawnIdentity: resolveCodexAppServerSpawnIdentity(startOptions),
            signal: abandonSignal,
          }),
        )
      : undefined;
    if (
      runtimeArtifactModule &&
      runtimeArtifactBeforeStart &&
      params.expectedRuntimeArtifact &&
      !runtimeArtifactModule.validateCodexAppServerRuntimeArtifactCapture(
        params.expectedRuntimeArtifact,
        runtimeArtifactBeforeStart,
      )
    ) {
      if (index + 1 < startOptionsCandidates.length) {
        continue;
      }
      throw new Error("Codex app-server runtime artifact does not match verified inference");
    }
    assertStartupCurrent();
    let starting: Promise<CodexAppServerClient> | undefined;
    let client: CodexAppServerClient;
    try {
      client = await waitForStartup(() => {
        starting = CodexAppServerClient.start(startOptions, async () => {
          await params.assertCurrentAsync?.();
          assertStartupCurrent();
        });
        return starting;
      });
    } catch (initialError) {
      // A timed-out registration may settle later; it cannot publish a live
      // client after the acquisition owner has already released its claim.
      let error = initialError;
      if (starting) {
        await ownCodexStartup(
          params.lifetime,
          starting.then(
            (lateClient) => lateClient.closeAndWait(),
            (startupError: unknown) => {
              error = startupError;
            },
          ),
        );
      }
      if (yieldInstalledCodex(index, startOptions.command, error)) {
        continue;
      }
      throw error;
    }
    client.addCloseHandler((closedClient) => {
      // Retired transports leave liveClients on exit; their admitted local work
      // must still settle before this plugin generation releases its resources.
      void ownCodexStartup(params.lifetime, closedClient.waitForCloseWork());
    });
    let ready = false;
    try {
      const nativeCommandAtStart =
        startOptions.commandSource === "resolved-managed"
          ? resolveManagedCodexNativeCommand(startOptions.command)
          : undefined;
      getSharedCodexAppServerClientState().startMetadata.set(client, {
        requestedStartOptions: params.requestedStartOptions,
        startOptions,
        agentDir: params.agentDir,
        ...(nativeCommandAtStart ? { nativeCommand: nativeCommandAtStart } : {}),
        ...(desktopGeneration ? { desktopGeneration } : {}),
      });
      assertStartupCurrent();
      params.onStartedClient?.(client);
      try {
        await waitForStartup(
          () => client.initialize(),
          () => buildCodexAppServerInitializeTimeoutError(client),
          // A hanging installed Codex leaves time to start the bundled fallback.
          startOptions.commandSource === "resolved-managed" &&
            index + 1 < startOptionsCandidates.length &&
            readInstalledCodexAppServerStatus(startOptions.command) !== undefined
            ? INSTALLED_CODEX_START_TIMEOUT_MS
            : undefined,
        );
        if (startOptions.commandSource === "resolved-managed") {
          assertInstalledCodexAppServerVersion(startOptions.command, client.getServerVersion());
        }
      } catch (error) {
        // The installed check runs first so an unsupported version also drops it.
        if (
          yieldInstalledCodex(index, startOptions.command, error) ||
          (startOptions.commandSource === "resolved-managed" &&
            index < startOptionsCandidates.length - 1 &&
            isUnsupportedCodexAppServerVersionError(error))
        ) {
          continue;
        }
        throw error;
      }
      assertStartupCurrent();
      params.onInitializedClient?.();
      await waitForStartup(() =>
        observeCodexCatalogClient(client, {
          startOptions: params.requestedStartOptions,
          agentDir: params.agentDir,
        }),
      );

      let runtimeArtifact: AgentHarnessRuntimeArtifactBinding | undefined;
      if (runtimeArtifactModule && runtimeArtifactBeforeStart) {
        runtimeArtifact = await waitForStartup(() =>
          runtimeArtifactModule.finalizeCodexAppServerRuntimeArtifact({
            before: runtimeArtifactBeforeStart,
            startOptions,
            spawnIdentity: resolveCodexAppServerSpawnIdentity(startOptions),
            runtimeIdentity: client.getRuntimeIdentity(),
            signal: abandonSignal,
          }),
        );
        if (
          params.expectedRuntimeArtifact &&
          (runtimeArtifact.id !== params.expectedRuntimeArtifact.id ||
            runtimeArtifact.fingerprint !== params.expectedRuntimeArtifact.fingerprint)
        ) {
          throw new Error("Codex app-server runtime artifact does not match verified inference");
        }
      }
      ensureCodexAppServerClientRuntime(
        client,
        {
          agentDir: params.agentDir,
          authProfileId: params.authProfileId ?? undefined,
          authMode:
            params.preparedAuth?.kind === "api-key" || isCodexResponsesOAuth(params.preparedAuth)
              ? "prepared-api-key"
              : "profile",
          ...(params.authProfileStore ? { authProfileStore: params.authProfileStore } : {}),
          config: params.config,
          onAuthRefreshFailure: () => retireSharedCodexAppServerClientIfCurrent(client),
        },
        () => refreshSharedClientIdleRetirement(client),
      );

      assertStartupCurrent();
      const authHandoff = await waitForStartup(() =>
        applyCodexAppServerAuthProfile({
          client,
          agentDir: params.agentDir,
          authProfileId: params.authProfileId,
          preparedAuth: params.preparedAuth,
          authRequirement: params.authRequirement,
          startOptions,
          config: params.config,
          assertCurrent: assertStartupCurrent,
          assertCurrentAsync: params.assertCurrentAsync,
          ...(params.authProfileStore ? { authProfileStore: params.authProfileStore } : {}),
        }),
      );
      const ownsInference =
        startOptions.transport === "stdio" &&
        nativeCommandAtStart &&
        !isCodexAppServerProxyLaunch(startOptions.args);
      // Desktop binaries launched as our direct stdio child share the same
      // request-local carrier; attachments and proxy launches are not owned.
      // Subscription sharing retains its separate managed-package restriction.
      if (
        isCodexResponsesOAuth(params.preparedAuth) &&
        (!ownsInference || desktopGeneration || desktopCommand)
      ) {
        throw new Error("ChatGPT subscription sharing requires a managed local Codex process.");
      }
      if (ownsInference) {
        const prepared = params.preparedAuth;
        ownCodexInferenceClient(
          client,
          startOptions,
          isCodexResponsesOAuth(prepared) && prepared?.kind === "profile"
            ? await waitForStartup(() =>
                createCodexResponsesOAuth({
                  profileId: prepared.profileId,
                  store: prepared.store,
                  fingerprint: prepared.snapshot.secretFreeCacheKey,
                  agentDir: params.agentDir,
                  config: params.config,
                }),
              )
            : undefined,
        );
      }
      recordCodexAppServerAuthHandoff(client, authHandoff);
      if (runtimeArtifactModule && runtimeArtifact) {
        runtimeArtifactModule.bindCodexAppServerRuntimeArtifact(client, runtimeArtifact);
      }
      assertStartupCurrent();
      ready = true;
      return client;
    } finally {
      if (!ready) {
        await ownCodexStartup(params.lifetime, client.closeAndWait());
      }
    }
  }
  throw new Error("Managed Codex app-server fallback candidates were exhausted.");
}
