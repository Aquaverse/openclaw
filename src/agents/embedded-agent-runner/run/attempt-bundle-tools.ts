import { observeDiagnosticsTimelinePhases } from "../../../infra/diagnostics-timeline.js";
import { getPluginToolMeta } from "../../../plugins/tool-metadata.js";
import { createBundleLspToolRuntime } from "../../agent-bundle-lsp-runtime.js";
import { materializeBundleMcpToolsForRun } from "../../agent-bundle-mcp-tools.js";
import { wrapToolWithAbortSignal } from "../../agent-tools.abort.js";
import { wrapToolWithBeforeToolCallHook } from "../../agent-tools.before-tool-call.wrapper.js";
import { filterLocalModelLeanTools } from "../../local-model-lean.js";
import { recordAgentCleanupFailure } from "../../run-cleanup-timeout.js";
import { normalizeAgentRuntimeTools } from "../../runtime-plan/tools.js";
import { createRuntimeToolMatcher } from "../../tool-policy-match.js";
import { replaceWithEffectiveToolAllowlist } from "../../tool-policy.js";
import { filterRuntimeCompatibleTools } from "../../tool-schema-projection.js";
import {
  withRuntimeToolSchemaQuarantine,
  type RuntimeToolSchemaQuarantineRecorder,
} from "../../tool-schema-quarantine.js";
import { captureFinalEffectiveCronCreatorToolAllowlist } from "../../tools/cron-tool-creator-cap.js";
import { applyFinalEffectiveToolPolicy } from "../effective-tool-policy.js";
import { log } from "../logger.js";
import type { EmbeddedAttemptSetup } from "./attempt-setup.js";
import {
  applyEmbeddedAttemptToolsAllow,
  shouldCreateBundleLspRuntimeForAttempt,
} from "./attempt-tool-construction-plan.js";
import type { prepareEmbeddedAttemptToolBase } from "./attempt-tool-prepare.js";
import type { EmbeddedRunAttemptParams } from "./types.js";

type PreparedToolBase = Awaited<ReturnType<typeof prepareEmbeddedAttemptToolBase>>;

export async function prepareEmbeddedAttemptBundleTools(params: {
  agentDir: string;
  attempt: EmbeddedRunAttemptParams;
  setup: EmbeddedAttemptSetup;
  isRawModelRun: boolean;
  preparedToolBase: PreparedToolBase;
}) {
  using phases = observeDiagnosticsTimelinePhases("attempt.bundle-tools.normalize");
  const {
    cronCreatorToolAllowlist,
    cronCreatorToolAllowlistCaptureRef,
    effectiveToolsAllow,
    inheritedToolAllowlist,
    additionalInheritedToolNamesRef,
    localModelLeanPreserveToolNames,
    runtimeCapabilityProfile,
    toolsEnabled,
    toolsRaw,
  } = params.preparedToolBase;
  const normalizeTools = (
    tools: Parameters<typeof normalizeAgentRuntimeTools>[0]["tools"],
    recordQuarantine: RuntimeToolSchemaQuarantineRecorder,
  ) =>
    normalizeAgentRuntimeTools({
      runtimePlan: params.attempt.runtimePlan,
      tools,
      provider: params.attempt.provider,
      config: params.attempt.config,
      workspaceDir: params.setup.effectiveWorkspace,
      env: process.env,
      modelId: params.attempt.modelId,
      modelApi: params.attempt.model.api,
      model: params.attempt.model,
      runtimeHandle: params.setup.getProviderRuntimeHandle(),
      onPreNormalizationSchemaDiagnostics: (diagnostics, sourceTools) =>
        recordQuarantine({
          diagnostics,
          tools: sourceTools,
          runId: params.attempt.runId,
          agentId: params.setup.sessionAgentId,
          sessionKey: params.attempt.sessionKey,
          sessionId: params.attempt.sessionId,
        }),
    });
  const tools = await withRuntimeToolSchemaQuarantine((record) =>
    normalizeTools(toolsEnabled ? toolsRaw : [], record),
  );
  phases.mark("attempt.bundle-tools.mcp-config");
  const discovery = params.preparedToolBase.mcpDiscovery;
  const { auxiliaryToolsEnabled, bundleMetadataSnapshot, bundleManifestRegistry } = discovery;
  let clientTools = auxiliaryToolsEnabled ? params.attempt.clientTools : undefined;
  // Client functions share the attempt's authority; filter before their names
  // can reserve bundled tools or enter deferred catalogs and provider requests.
  if (clientTools && effectiveToolsAllow) {
    const matchesRuntime = createRuntimeToolMatcher(effectiveToolsAllow);
    clientTools = clientTools.filter((definition) => matchesRuntime(definition.function.name));
  }
  phases.mark("attempt.bundle-tools.mcp-acquire");
  const bundleMcpAcquisition = await discovery.take();
  phases.mark("attempt.bundle-tools.mcp-materialize");
  const bundleMcpRuntime = bundleMcpAcquisition
    ? await materializeBundleMcpToolsForRun({
        ...bundleMcpAcquisition,
        agentId: params.setup.sessionAgentId,
        operatorConnect: params.attempt.config
          ? {
              cfg: params.attempt.config,
              metadata: bundleMetadataSnapshot,
              senderIsOwner: params.attempt.senderIsOwner,
              chatType: params.attempt.chatType,
              isTurnTainted: params.attempt.isTurnTainted,
              toolOverrides: params.attempt.toolOverrides,
              toolDenylist: runtimeCapabilityProfile.policy.explicitToolDenylist,
            }
          : undefined,
        reservedToolNames: [
          ...tools.map((tool) => tool.name),
          ...(clientTools?.map((tool) => tool.function.name) ?? []),
        ],
      })
    : undefined;
  let bundleLspRuntime: Awaited<ReturnType<typeof createBundleLspToolRuntime>> | undefined;
  try {
    phases.mark("attempt.bundle-tools.lsp");
    const bundleLspEnabled = shouldCreateBundleLspRuntimeForAttempt({
      toolsEnabled: auxiliaryToolsEnabled,
      toolsAllow: params.attempt.toolsAllow,
    });
    bundleLspRuntime = bundleLspEnabled
      ? await createBundleLspToolRuntime({
          workspaceDir: params.setup.effectiveWorkspace,
          cfg: params.attempt.config,
          abortSignal: params.attempt.abortSignal,
          manifestRegistry: bundleManifestRegistry,
          reservedToolNames: [
            ...tools.map((tool) => tool.name),
            ...(clientTools?.map((tool) => tool.function.name) ?? []),
            ...(bundleMcpRuntime?.tools.map((tool) => tool.name) ?? []),
          ],
        })
      : undefined;
    phases.mark("attempt.bundle-tools.policy");
    const applyRuntimeAllowlist = (bundleTools: typeof toolsRaw) =>
      applyEmbeddedAttemptToolsAllow(bundleTools, effectiveToolsAllow, {
        toolMeta: (tool) => getPluginToolMeta(tool),
      });
    const applyBundlePolicy = (bundledTools: typeof toolsRaw) =>
      applyFinalEffectiveToolPolicy({
        bundledTools,
        config: params.attempt.config,
        workspaceDir: params.setup.effectiveWorkspace,
        metadataSnapshot: bundleMetadataSnapshot,
        conversationCapabilityProfile: runtimeCapabilityProfile,
        warn: (message) => log.warn(message),
      });
    const filteredBundledTools = applyBundlePolicy([
      ...applyRuntimeAllowlist(bundleMcpRuntime?.tools ?? []),
      ...applyRuntimeAllowlist(bundleLspRuntime?.tools ?? []),
    ]);
    if (bundleMcpRuntime?.restrictAppTools) {
      // The view outlives this attempt; capture policy against the complete MCP catalog now.
      bundleMcpRuntime.restrictAppTools(
        applyBundlePolicy(
          applyRuntimeAllowlist(bundleMcpRuntime.appTools ?? bundleMcpRuntime.tools),
        ),
      );
    }
    phases.mark("attempt.bundle-tools.bundle-normalize");
    const normalizedBundledTools = (
      filteredBundledTools.length > 0
        ? await withRuntimeToolSchemaQuarantine((record) =>
            normalizeTools(filteredBundledTools, record),
          )
        : filteredBundledTools
    ).map((tool) => wrapToolWithBeforeToolCallHook(tool, params.preparedToolBase.toolHookContext));
    const projectTools = (
      coreTools: typeof toolsRaw,
      recordQuarantine: RuntimeToolSchemaQuarantineRecorder,
    ) => {
      const projectedTools = filterLocalModelLeanTools({
        tools: [...coreTools, ...normalizedBundledTools].map((tool) =>
          wrapToolWithAbortSignal(tool, params.preparedToolBase.toolAbortSignal),
        ),
        config: params.attempt.config,
        agentId: params.setup.sessionAgentId,
        preserveToolNames: localModelLeanPreserveToolNames,
      });
      const schemaProjection = filterRuntimeCompatibleTools(projectedTools);
      // Cron is constructed before bundled tools; capture only the executable
      // surface that survived provider normalization and schema quarantine.
      captureFinalEffectiveCronCreatorToolAllowlist(
        cronCreatorToolAllowlist,
        cronCreatorToolAllowlistCaptureRef,
        schemaProjection.tools,
        (tool) => getPluginToolMeta(tool),
      );
      if (inheritedToolAllowlist?.length) {
        // Runtime availability limits this turn; independently approved workspace
        // capabilities remain delegable under the same final runtime cap.
        replaceWithEffectiveToolAllowlist(inheritedToolAllowlist, [
          ...schemaProjection.tools,
          ...applyEmbeddedAttemptToolsAllow(
            toolsEnabled ? additionalInheritedToolNamesRef.map((name) => ({ name })) : [],
            effectiveToolsAllow,
          ),
        ]);
      }
      recordQuarantine({
        diagnostics: schemaProjection.diagnostics,
        tools: projectedTools,
        runId: params.attempt.runId,
        agentId: params.setup.sessionAgentId,
        sessionKey: params.attempt.sessionKey,
        sessionId: params.attempt.sessionId,
      });
      return schemaProjection.tools;
    };
    phases.mark("attempt.bundle-tools.project");
    const uncompactedEffectiveTools = await withRuntimeToolSchemaQuarantine((record) =>
      projectTools(tools, record),
    );
    return {
      bundleLspRuntime,
      bundleMcpRuntime,
      clientTools,
      tools,
      uncompactedEffectiveTools,
      refreshTools: (recordQuarantine: RuntimeToolSchemaQuarantineRecorder) => {
        const nextTools = normalizeTools(toolsEnabled ? toolsRaw : [], recordQuarantine);
        tools.splice(0, tools.length, ...nextTools);
        const nextEffectiveTools = projectTools(tools, recordQuarantine);
        uncompactedEffectiveTools.splice(
          0,
          uncompactedEffectiveTools.length,
          ...nextEffectiveTools,
        );
      },
    };
  } catch (error) {
    phases.mark("attempt.bundle-tools.cleanup");
    const cleanup = await Promise.allSettled(
      [bundleMcpRuntime, bundleLspRuntime].map(async (runtime) => await runtime?.dispose()),
    );
    if (cleanup.some((result) => result.status === "rejected")) {
      recordAgentCleanupFailure();
    }
    throw error;
  }
}
