import { releaseSessionMcpRuntime } from "../../agent-bundle-mcp-manager-cleanup.js";
import { TOOL_NAME_SEPARATOR } from "../../agent-bundle-mcp-names.js";
import { loadSessionMcpConfig } from "../../agent-bundle-mcp-runtime-config.js";
import { acquireSessionMcpRuntime } from "../../agent-bundle-mcp-tools.js";
import type { prepareConversationCapabilityProfile } from "../../conversation-capability-profile.js";
import { log } from "../logger.js";
import type { EmbeddedAttemptSetup } from "./attempt-setup.js";
import { shouldCreateBundleMcpRuntimeForAttempt } from "./attempt-tool-construction-plan.js";
import type { EmbeddedRunAttemptParams } from "./types.js";

// Discovery only. Binding names and publishing tools must wait for core policy and reservations.
export function startAttemptMcpDiscovery(params: {
  agentDir: string;
  attempt: EmbeddedRunAttemptParams;
  setup: EmbeddedAttemptSetup;
  isRawModelRun: boolean;
  toolsEnabled: boolean;
  skipMcp?: boolean;
  runtimeCapabilityProfile: Awaited<ReturnType<typeof prepareConversationCapabilityProfile>>;
}) {
  const started = performance.now();
  const { toolsEnabled, runtimeCapabilityProfile } = params;
  const auxiliaryToolsEnabled =
    toolsEnabled &&
    params.attempt.trigger !== "memory" &&
    !params.attempt.disableTools &&
    !params.isRawModelRun &&
    runtimeCapabilityProfile.policy.globalPolicy?.deny?.some((name) => name.trim() === "*") !==
      true;
  const bundleMetadataSnapshot = params.setup.getCurrentAttemptPluginMetadataSnapshot();
  // Scoped registries are partial views; only complete snapshots can bypass bundle discovery.
  const bundleManifestRegistry =
    bundleMetadataSnapshot?.pluginIds === undefined
      ? bundleMetadataSnapshot?.manifestRegistry
      : undefined;
  const mcpConfig = {
    workspaceDir: params.setup.effectiveWorkspace,
    cfg: params.attempt.config,
    manifestRegistry: bundleManifestRegistry,
    toolOverrides: params.attempt.toolOverrides,
    toolDenylist: runtimeCapabilityProfile.policy.explicitToolDenylist,
  };
  const bundleMcpEnabled = shouldCreateBundleMcpRuntimeForAttempt({
    toolsEnabled: auxiliaryToolsEnabled && !params.skipMcp,
    toolsAllow: params.attempt.toolsAllow,
    resolveConfiguredMcpNamespaces: () => {
      const configuredNames = Object.keys(params.attempt.config?.mcp?.servers ?? {});
      if (configuredNames.length === 0) {
        return [];
      }
      const { loaded, safeServerNamesByServer } = loadSessionMcpConfig({
        ...mcpConfig,
        logDiagnostics: false,
      });
      // Use the complete merged declaration order: bundled peers can own a
      // collision suffix before a configured server. This does not connect MCP.
      return configuredNames.flatMap((name) => {
        const safeName = Object.hasOwn(loaded.mcpServers, name)
          ? safeServerNamesByServer.get(name)
          : undefined;
        return safeName ? [`${safeName}${TOOL_NAME_SEPARATOR}`] : [];
      });
    },
  });

  const bundleMcpAcquisition = bundleMcpEnabled
    ? acquireSessionMcpRuntime({
        ...mcpConfig,
        sessionId: params.attempt.sessionId,
        sessionKey: params.attempt.sessionKey,
        agentId: params.setup.sessionAgentId,
        agentDir: params.agentDir,
        // senderId is only set from the verified inbound sender (sessionCtx.SenderId
        // or the triggering run's sender on follow-ups). Cron/subagent runs
        // leave it unset, so requester-scoped MCP stays fail-closed for those paths.
        requesterSenderId: params.attempt.senderId,
        agentAccountId: params.attempt.agentAccountId,
        messageChannel: params.attempt.messageChannel ?? params.attempt.messageProvider,
      })
    : undefined;

  let pending = bundleMcpAcquisition?.then(async (lease) => {
    if (!lease) {
      return;
    }
    const acquired = performance.now();
    try {
      // getCatalog coalesces discovery. Materialization still observes invalidations.
      await lease.runtime.getCatalog();
      return lease;
    } catch (error) {
      await releaseSessionMcpRuntime(lease);
      throw error;
    } finally {
      const elapsed = Math.round(performance.now() - started);
      if (elapsed >= 250) {
        log.warn(
          `[trace:mcp] attemptDiscoveryMs=${elapsed} acquireMs=${Math.round(acquired - started)} catalogMs=${Math.round(performance.now() - acquired)}`,
        );
      }
    }
  });
  // Preparation can fail before the consumer awaits this lease.
  void pending?.catch(() => undefined);
  const take = () => {
    const result = pending;
    pending = undefined;
    return result;
  };
  return {
    auxiliaryToolsEnabled,
    bundleMetadataSnapshot,
    bundleManifestRegistry,
    take,
    async dispose() {
      const lease = await take()?.catch(() => undefined);
      if (lease) {
        await releaseSessionMcpRuntime(lease);
      }
    },
  };
}
