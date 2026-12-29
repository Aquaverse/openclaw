import { setImmediate as nextTurn } from "node:timers/promises";
import { selectApplicableRuntimeConfig } from "../config/config.js";
import { isEmbeddedMode } from "../infra/embedded-mode.js";
import { logInfo } from "../logger.js";
import { getActiveSecretsRuntimeConfigSnapshot } from "../secrets/runtime-state.js";
import { getActiveRuntimeWebToolsMetadataFromState } from "../secrets/runtime-web-tools-state.js";
import { resolveOpenClawStateSqlitePath } from "../state/openclaw-state-db.paths.js";
import {
  hasMultipleSessionSharingIdentities,
  isUserProfileCatalogReady,
  prepareUserProfileCatalog,
} from "../state/user-profile-list.js";
import { prepareWebSearchConfiguration } from "../web-search/runtime.js";
import {
  resolveAgentDir,
  resolveAgentWorkspaceDir,
  resolveSessionAgentIds,
} from "./agent-scope.js";
import { ensureAuthProfileStoreWithoutExternalProfilesAsync } from "./auth-profiles/store-runtime.js";
import { resolveSessionToolListingClientCaps } from "./openclaw-tools.client-caps.js";
import { resolveCapturedOpenClawToolsFsPolicy } from "./openclaw-tools.fs-policy.js";
import { resolveOptionalMediaToolFactoryPlan } from "./openclaw-tools.media-factory-plan.js";
import { prepareProgressCardToolForOpenClawTools } from "./openclaw-tools.registration.js";
import type { OpenClawToolsOptions } from "./openclaw-tools.types.js";
import { getPreparedModelRuntimeAuthStore } from "./prepared-model-runtime-auth.js";
import { withPreparedSessionCapabilityRead } from "./subagents/spawn/subagent-session-store.js";
import type { PreparedToolConstruction } from "./tool-construction-preparation.js";
import { hasGenerationToolAvailabilityAsync } from "./tools/media-tool-shared.js";
import { createOpenClawDelegateToolsForRunAsync } from "./tools/openclaw-delegate-tool.js";
import { resolveWorkspaceRoot } from "./workspace-dir.js";

export async function prepareOpenClawTools(
  options: OpenClawToolsOptions | undefined,
  shared: PreparedToolConstruction,
) {
  const captured = { ...options, config: shared.config };
  let sliceStart = performance.now();
  const checkpoint = async (stage: string) => {
    captured.recordToolPrepStage?.(`openclaw-tools:${stage}`);
    if (performance.now() - sliceStart >= 16) {
      await nextTurn();
      sliceStart = performance.now();
    }
    shared.assertCurrent();
    captured.assertInvocationCurrent?.();
  };
  captured.listingClientCaps ??= await withPreparedSessionCapabilityRead(() =>
    resolveSessionToolListingClientCaps(captured),
  );
  const { sessionAgentId } = resolveSessionAgentIds({
    sessionKey: captured.runSessionKey ?? captured.agentSessionKey,
    config: captured.config,
    agentId: captured.requesterAgentIdOverride,
  });
  captured.authProfileStore ??= captured.preparedModelRuntime
    ? getPreparedModelRuntimeAuthStore(captured.preparedModelRuntime)
    : undefined;
  captured.authProfileStore ??= await ensureAuthProfileStoreWithoutExternalProfilesAsync(
    captured.agentDir ?? resolveAgentDir(captured.config ?? {}, sessionAgentId),
    { allowKeychainPrompt: false },
  );
  captured.fsPolicy = resolveCapturedOpenClawToolsFsPolicy(captured, sessionAgentId);
  await checkpoint("session-auth");
  const parallelStart = performance.now();
  const recordParallel = <T>(stage: string, result: T) => {
    const elapsed = Math.round(performance.now() - parallelStart);
    if (elapsed >= 250) {
      logInfo(`[trace:tools] ${stage}Ms=${elapsed}`);
    }
    return result;
  };
  const [delegated, webSearchConfigured] = await Promise.all([
    isEmbeddedMode()
      ? []
      : createOpenClawDelegateToolsForRunAsync({ ...captured, sessionAgentId }, shared).then(
          (result) => recordParallel("delegate", result),
        ),
    captured.webSearchEnabled === false || captured.config?.tools?.web?.search?.enabled === false
      ? undefined
      : prepareWebSearchConfiguration({
          config: captured.config,
          agentDir: captured.agentDir ?? resolveAgentDir(captured.config ?? {}, sessionAgentId),
          authStore: captured.authProfileStore,
          ...(captured.authProfileStoreSource !== undefined
            ? { resolveAuthProfileStoreSource: () => captured.authProfileStoreSource === true }
            : {}),
          runtimeWebSearch: getActiveRuntimeWebToolsMetadataFromState()?.search,
        }).then((result) => recordParallel("webSearch", result)),
  ]);
  await checkpoint("delegate-web-search");
  const runtimeSnapshot = getActiveSecretsRuntimeConfigSnapshot();
  const availabilityConfig =
    selectApplicableRuntimeConfig({
      inputConfig: captured.config,
      runtimeConfig: runtimeSnapshot?.config,
      runtimeSourceConfig: runtimeSnapshot?.sourceConfig,
    }) ?? captured.config;
  const inferredWorkspaceDir =
    captured.workspaceDir || !captured.config
      ? undefined
      : resolveAgentWorkspaceDir(captured.config, sessionAgentId);
  const workspaceDir = resolveWorkspaceRoot(captured.workspaceDir ?? inferredWorkspaceDir);
  const mediaPlan = resolveOptionalMediaToolFactoryPlan({
    config: availabilityConfig,
    workspaceDir,
    authStore: captured.authProfileStore,
    toolAllowlist: captured.pluginToolAllowlist,
    toolDenylist: captured.pluginToolDenylist,
    preparedModelRuntime: captured.preparedModelRuntime,
  });
  await checkpoint("media-plan");
  const prepareMediaAvailability = async (
    tool: "imageGenerate" | "videoGenerate" | "musicGenerate",
    providerKey:
      | "imageGenerationProviders"
      | "videoGenerationProviders"
      | "musicGenerationProviders",
    kind: "image" | "video" | "music",
  ) =>
    mediaPlan[tool] &&
    (await hasGenerationToolAvailabilityAsync({
      cfg: availabilityConfig,
      agentDir: captured.agentDir,
      workspaceDir,
      authStore: captured.authProfileStore,
      modelConfig: availabilityConfig?.agents?.defaults?.mediaModels?.[kind],
      providerKey,
      providers: captured.preparedModelRuntime?.mediaCapabilityProviders?.[providerKey],
    }));
  const [imageGenerate, videoGenerate, musicGenerate, progressCardAvailable] = await Promise.all([
    prepareMediaAvailability("imageGenerate", "imageGenerationProviders", "image"),
    prepareMediaAvailability("videoGenerate", "videoGenerationProviders", "video"),
    prepareMediaAvailability("musicGenerate", "musicGenerationProviders", "music"),
    prepareProgressCardToolForOpenClawTools({ ...captured, agentId: sessionAgentId }),
  ]);
  await checkpoint("media-availability");
  let personalInstructionsEnabled = false;
  if (!isEmbeddedMode()) {
    const profileOptions = { env: shared.env };
    const catalog = isUserProfileCatalogReady(resolveOpenClawStateSqlitePath(shared.env))
      ? undefined
      : await prepareUserProfileCatalog(profileOptions);
    try {
      personalInstructionsEnabled = hasMultipleSessionSharingIdentities(profileOptions);
    } finally {
      catalog?.release();
    }
  }
  await checkpoint("user-profile");
  return {
    captured,
    delegated,
    webSearchConfigured,
    personalInstructionsEnabled,
    mediaTools: { ...mediaPlan, imageGenerate, videoGenerate, musicGenerate },
    progressCardAvailable,
  };
}
