import type { OpenClawConfig } from "../config/types.openclaw.js";
import type { GatewayScheduler } from "../infra/gateway-scheduler.js";
import { createHostIoPressureProbe } from "../infra/host-io-pressure.js";
import {
  isConstrainedProcessLowOnMemory,
  readProcessAvailableMemoryBytes,
} from "../infra/host-memory.js";
import { getActiveGatewayRootWorkCount } from "../process/gateway-work-admission.js";
import { scheduleGatewayIdleTask, type GatewayIdleTaskHandle } from "./server-idle-task.js";
import type { GatewayStartupTrace } from "./server-startup-trace.js";

const GATEWAY_HANDLER_PREWARM_RETRY_DELAY_MS = 250;

type GatewayHandlerPrewarmItem = {
  name: string;
  requiresControlUi?: boolean;
  notBeforeMs?: number;
  waitForIdle?: boolean;
  load: (isCancelled: () => boolean) => Promise<unknown>;
};

function gatewayPrewarmItems(getConfig: () => OpenClawConfig): GatewayHandlerPrewarmItem[] {
  const desktop = process.env.OPENCLAW_LAUNCHD_LABEL === "ai.pepio";
  const items: GatewayHandlerPrewarmItem[] = [
    {
      name: "session-history-worker",
      requiresControlUi: true,
      // Browser loading must not defer preparation of the worker its first history read needs.
      waitForIdle: false,
      load: async (isCancelled) => {
        const { prewarmGatewaySessionHistory } = await import("./server-history-prewarm.js");
        if (!isCancelled()) {
          await prewarmGatewaySessionHistory(getConfig(), { isCancelled });
        }
      },
    },
    ...[
      ...(desktop ? ["plugins.controlUi.list"] : []),
      "chat.history",
      "chat.send",
      "sessions.list",
    ].map((method): GatewayHandlerPrewarmItem => ({
      name: method,
      waitForIdle: method !== "plugins.controlUi.list",
      requiresControlUi: true,
      load: async (isCancelled) => {
        const [{ coreGatewayHandlers }, { prepareGatewayRequestHandler }] = await Promise.all([
          import("./server-methods/core-handlers.js"),
          import("./server-methods/lazy-core-handlers.js"),
        ]);
        if (!isCancelled()) {
          const handler = coreGatewayHandlers[method];
          if (!handler) {
            throw new Error(`Gateway prewarm handler not found: ${method}`);
          }
          await prepareGatewayRequestHandler(handler);
        }
      },
    })),
    { name: "agent-events", load: () => import("./server-chat.js") },
    { name: "session-key", load: () => import("./server-session-key.js") },
  ];
  // Keep first-write planning ahead of the delayed catalogs, but yield to live work.
  if (desktop) {
    items.push({
      name: "desktop-session-lifecycle",
      requiresControlUi: true,
      load: async (isCancelled) => {
        const { resolveDefaultAgentId } = await import("../agents/agent-scope.js");
        const { prewarmDesktopSessionLifecycle } = await import("./server-history-prewarm.js");
        const config = getConfig();
        await prewarmDesktopSessionLifecycle(config, resolveDefaultAgentId(config), isCancelled);
      },
    });
  }
  items.push(
    {
      name: "context-window-cache",
      notBeforeMs: desktop ? 20_000 : 5_000,
      load: async (isCancelled) => {
        const { prewarmContextWindowCacheAfterReady } = await import("../agents/context.js");
        if (!isCancelled()) {
          await prewarmContextWindowCacheAfterReady({ config: getConfig(), isCancelled });
        }
      },
    },
    {
      name: "memory-search",
      load: async (isCancelled) => {
        const { getMemoryCapabilityRegistration } = await import("../plugins/memory-state.js");
        if (isCancelled() || getMemoryCapabilityRegistration()?.pluginId !== "memory-core") {
          return;
        }
        const { loadBundledPluginPublicArtifactModuleSync } =
          await import("../plugins/public-surface-loader.js");
        if (isCancelled()) {
          return;
        }
        const { prewarmMemorySearchWorker } = loadBundledPluginPublicArtifactModuleSync<{
          prewarmMemorySearchWorker: (config: OpenClawConfig) => Promise<void>;
        }>({ dirName: "memory-core", artifactBasename: "prewarm-api.js" });
        await prewarmMemorySearchWorker(getConfig());
      },
    },
    {
      name: "plugins",
      requiresControlUi: true,
      load: async (isCancelled) => {
        const { listManagedPlugins } = await import("../plugins/management-service.js");
        if (!isCancelled()) {
          await listManagedPlugins({ config: getConfig() });
        }
      },
    },
  );
  if (desktop) {
    // Warm only the default local discovery plan. Eligibility, remote connections
    // and the session snapshot still belong to foreground admission.
    items.push({
      name: "desktop-skill-plan",
      requiresControlUi: true,
      notBeforeMs: 25_000,
      load: async (isCancelled) => {
        const { resolveAgentWorkspaceDir, resolveDefaultAgentId } =
          await import("../agents/agent-scope.js");
        if (isCancelled()) {
          return;
        }
        const { getAgentWorkspaceAccess } = await import("../agents/workspace-access.js");
        const { ensureSkillsWatcher } = await import("../skills/runtime/refresh.js");
        if (!isCancelled()) {
          const config = getConfig();
          const agentId = resolveDefaultAgentId(config);
          const workspaceDir = resolveAgentWorkspaceDir(config, agentId);
          if (
            config.skills?.load?.watch !== false &&
            !getAgentWorkspaceAccess(workspaceDir, "loadSkills")
          ) {
            await ensureSkillsWatcher({ workspaceDir, config, agentId });
          }
        }
      },
    });
    items.push({
      name: "desktop-reply-dispatch",
      requiresControlUi: true,
      notBeforeMs: 30_000,
      load: async (isCancelled) => {
        const { loadGetReplyFromConfigRuntime } =
          await import("../auto-reply/reply/dispatch-from-config.runtime-loaders.js");
        if (!isCancelled() && !isConstrainedProcessLowOnMemory()) {
          await loadGetReplyFromConfigRuntime();
        }
      },
    });
    // Session updates serve history. Agent runners stay lazy until a turn needs them.
    items.push({
      name: "loadSessionUpdatesRuntime",
      requiresControlUi: true,
      notBeforeMs: 30_000,
      load: async (isCancelled) => {
        const reply = await import("../auto-reply/reply/get-reply-run-helpers.js");
        if (!isCancelled()) {
          await reply.loadSessionUpdatesRuntime();
        }
      },
    });
  }
  // Headless clients retain the request-time loaders without paying for browser preparation.
  const headless = getConfig().gateway?.controlUi?.enabled === false;
  // Desktop navigation requests the scoped UI catalog. Full plugin management
  // and synchronous memory artifact discovery can stay lazy on this host.
  return items.filter(
    (item) =>
      !(headless && item.requiresControlUi) &&
      !(desktop && (item.name === "plugins" || item.name === "memory-search")),
  );
}

export function scheduleGatewayHandlerPrewarm(
  params: {
    scheduler: GatewayScheduler;
    getConfig: () => OpenClawConfig;
    startupTrace?: Pick<GatewayStartupTrace, "measure">;
    log: { warn: (msg: string) => void };
    waitForPostReadyWork?: () => Promise<void>;
  },
  firstPaintOnly = false,
): GatewayIdleTaskHandle {
  let stopped = false;
  const startedAt = params.scheduler.now();
  // Warm code and local facts without executing requests or acquiring live provider catalogs.
  const items = gatewayPrewarmItems(params.getConfig).filter(
    (item) =>
      !firstPaintOnly ||
      item.name === "session-history-worker" ||
      item.name === "plugins.controlUi.list",
  );
  let nextIndex = 0;
  let currentItemName = "unknown";
  let idleTask: GatewayIdleTaskHandle | undefined;

  const scheduleNext = () => {
    if (stopped) {
      return;
    }
    if (nextIndex >= items.length) {
      return;
    }
    void (async () => {
      await params.waitForPostReadyWork?.();
      if (stopped) {
        return;
      }
      const item = items[nextIndex++];
      if (!item) {
        return;
      }
      currentItemName = item.name;
      const isBusy = () =>
        item.waitForIdle !== false && getActiveGatewayRootWorkCount({ excludeCurrent: true }) > 0;
      const load = () => item.load(() => stopped || isBusy());
      idleTask = scheduleGatewayIdleTask({
        id: "startup:handler-prewarm",
        scheduler: params.scheduler,
        delayMs: Math.max(0, (item.notBeforeMs ?? 0) - (params.scheduler.now() - startedAt)),
        retryDelayMs: GATEWAY_HANDLER_PREWARM_RETRY_DELAY_MS,
        isClosing: () => stopped,
        isBusy,
        run: async () => {
          try {
            await (params.startupTrace
              ? params.startupTrace.measure(`post-ready.gateway-data.${item.name}`, load)
              : load());
          } finally {
            // Keep the outgoing join published until its lease and warning handler settle.
            void Promise.resolve(idleTask?.stop()).then(scheduleNext, scheduleNext);
          }
        },
        log: params.log,
        // Prewarm only improves latency; readiness and request-time loaders remain authoritative.
        errorMessage: `post-ready gateway data prewarm failed for ${item.name}`,
      });
    })().catch((err: unknown) => {
      params.log.warn(
        `post-ready gateway data prewarm failed for ${currentItemName}: ${String(err)}`,
      );
      scheduleNext();
    });
  };

  // One cache fill per event-loop turn lets immediate client work run between steps.
  scheduleNext();

  return {
    name: "handler-prewarm",
    stop: () => {
      stopped = true;
      return idleTask?.stop();
    },
  };
}

export function scheduleGatewayPrewarm(
  params: Parameters<typeof scheduleGatewayHandlerPrewarm>[0],
): GatewayIdleTaskHandle[] {
  // Leave scarce cgroup memory to requests; every warmup has a request-time loader.
  if (isConstrainedProcessLowOnMemory()) {
    // Keep only history and the scoped navigation handler on a desktop with reclaimable memory.
    if (
      process.platform === "darwin" &&
      process.env.OPENCLAW_LAUNCHD_LABEL === "ai.pepio" &&
      readProcessAvailableMemoryBytes() >= 2 * 1024 ** 3 &&
      params.getConfig().gateway?.controlUi?.enabled !== false
    ) {
      return [scheduleGatewayHandlerPrewarm(params, true)];
    }
    return [];
  }
  const hasIoPressure = createHostIoPressureProbe();
  return [
    scheduleGatewayHandlerPrewarm(params),
    scheduleGatewayIdleTask({
      id: "startup:dependency-template-prewarm",
      scheduler: params.scheduler,
      delayMs: process.env.OPENCLAW_LAUNCHD_LABEL === "ai.pepio" ? 30_000 : 0,
      retryDelayMs: 60_000,
      repeatDelayMs: 60_000,
      isClosing: () => false,
      isBusy: () => getActiveGatewayRootWorkCount({ excludeCurrent: true }) > 0,
      waitForReady: params.waitForPostReadyWork,
      run: async (signal) => {
        const { prewarmLocalWorkspaceTemplates } =
          await import("./worker-environments/local-workspace-prewarm.js");
        signal.throwIfAborted();
        await prewarmLocalWorkspaceTemplates({
          getConfig: params.getConfig,
          signal,
          shouldDefer: async () =>
            getActiveGatewayRootWorkCount({ excludeCurrent: true }) > 0 || (await hasIoPressure()),
        });
      },
      log: params.log,
      errorMessage: "post-ready sandbox dependency prewarm failed",
    }),
  ];
}
