import { withoutGatewayToolCallerIdentity } from "../agents/tools/gateway-caller-context.js";
import { PluginInstanceUnavailableError } from "../plugins/plugin-instance-error.js";
import { getPluginInstance } from "../plugins/plugin-instance-scope.js";
import { runOutsidePluginLifecycleLease } from "../plugins/plugin-lifecycle-lease.js";
import type { PluginRegistry } from "../plugins/registry-types.js";
import { runOutsidePluginRuntimeGenerationScope } from "../plugins/runtime/generation-scope.js";
import { runOutsideGatewayRootWorkAdmission } from "../process/gateway-work-admission.js";
import { runOutsideAsyncWorkScope } from "../shared/async-work-scope.js";
import { createDeferredCore } from "../shared/deferred.js";
import { runOutsideOperatorToolGatewayAuthority } from "./operator-tool-gateway-authority.js";
import type { GatewayStartupTrace } from "./server-startup-trace.js";

/** Channel tasks outlive their caller's authority, work scope, lease, and generation. */
export function runChannelAccountStartup<T>(start: () => T): T {
  return withoutGatewayToolCallerIdentity(() =>
    runOutsideOperatorToolGatewayAuthority(() =>
      runOutsidePluginLifecycleLease(() =>
        runOutsideGatewayRootWorkAdmission(() =>
          runOutsidePluginRuntimeGenerationScope(() => runOutsideAsyncWorkScope(start)),
        ),
      ),
    ),
  );
}

export type ChannelStartupOptions = {
  startupTrace?: Pick<GatewayStartupTrace, "measure">;
  deferStartupAccountStartsUntil?: Promise<void>;
};

export function createChannelStartup({
  startupTrace,
  deferStartupAccountStartsUntil,
}: ChannelStartupOptions) {
  const measureStartup = async <T>(name: string, run: () => T | Promise<T>): Promise<T> => {
    return startupTrace ? startupTrace.measure(name, run) : await run();
  };

  const traceHandoff = !deferStartupAccountStartsUntil && Boolean(startupTrace);
  const desktop = process.env.OPENCLAW_LAUNCHD_LABEL === "ai.pepio";
  // One queue per manager. Never hold the turn for the monitor lifetime.
  let turn: Promise<void> | undefined;
  const yieldToIO = (startup: boolean) => {
    if (!desktop || !startup) {
      return traceHandoff ? waitForChannelStartupHandoff() : undefined;
    }
    // Consecutive immediates can precede timers and dynamic import completions.
    // Give the previous monitor a short head start, never await its network I/O.
    turn = turn
      ? turn.then(
          () =>
            new Promise<void>((resolve) => {
              setTimeout(resolve, 50).unref();
            }),
        )
      : waitForChannelStartupHandoff();
    return turn;
  };
  return { measureStartup, yieldToIO };
}

function waitForChannelStartupHandoff(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve).unref();
  });
}

export async function runChannelAccountMonitor<T>(
  registry: PluginRegistry,
  pluginId: string | null | undefined,
  start: () => Promise<T>,
  controller: AbortController,
): Promise<T> {
  const record = registry.plugins.find((entry) => entry.id === pluginId);
  const instance = record && getPluginInstance(record);
  if (instance && !instance.acceptingCalls) {
    throw new PluginInstanceUnavailableError(instance.pluginId);
  }
  // Host-owned monitor custody drains after stop and cannot block replacement admission.
  const consumer = instance?.retainConsumer(undefined, undefined, "custody");
  const unsubscribe = instance?.onRetire(() => controller.abort());
  try {
    return await (consumer ? consumer.run(start) : start());
  } finally {
    unsubscribe?.();
    consumer?.release();
  }
}

export async function waitForDeferredAccountStart(
  deferred: Promise<void>,
  abortSignal: AbortSignal,
): Promise<void> {
  if (abortSignal.aborted) {
    return;
  }
  const aborted = createDeferredCore();
  const onAbort = () => aborted.resolve();
  abortSignal.addEventListener("abort", onAbort, { once: true });
  try {
    await Promise.race([deferred, aborted.promise]);
  } finally {
    abortSignal.removeEventListener("abort", onAbort);
  }
}
