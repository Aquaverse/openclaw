import { resolveGatewayStartupTiming } from "../../commands/gateway-startup-timing.js";
import type { GatewayService } from "../../daemon/service.js";
import { withCommandProcessScope } from "../../process/exec-spawn.js";
import { getAsyncWorkSignal } from "../../shared/async-work-scope.js";
import { formatCliCommand } from "../command-format.js";
import { resolveGatewayLifecycleContext } from "./lifecycle-context.js";
import type { StartPostCheckContext } from "./lifecycle-core.js";
import { createGatewayRestartDeadline } from "./restart-health-deadline.js";
import {
  DEFAULT_RESTART_HEALTH_DELAY_MS,
  formatGatewayRestartFailure,
  renderRestartDiagnostics,
  waitForGatewayHttpReadiness,
  waitForGatewayHealthyRestart,
} from "./restart-health.js";

// PackageKit owns software activation only. Leave ordinary CLI health checks strict.
export function requireChannelHealth() {
  return process.platform !== "darwin" || process.env.OPENCLAW_MAC_PKG_POSTINSTALL !== "1";
}

export async function checkGatewayStart(
  service: GatewayService,
  expectedPort: number | undefined,
  { fail, warnings }: StartPostCheckContext,
) {
  const { deadlineMs } = resolveGatewayStartupTiming();
  const context = await resolveGatewayLifecycleContext(service);
  const port = expectedPort ?? context.port;
  const checkChannels = requireChannelHealth();
  const deadlineAt = performance.now() + deadlineMs;
  const attempts = Math.ceil(deadlineMs / DEFAULT_RESTART_HEALTH_DELAY_MS);
  const healthDeadline = createGatewayRestartDeadline({
    timeoutMs: deadlineMs,
    signal: getAsyncWorkSignal(),
  });
  const [health, readiness] = await Promise.all([
    withCommandProcessScope(
      () =>
        waitForGatewayHealthyRestart({
          service,
          port,
          attempts,
          delayMs: DEFAULT_RESTART_HEALTH_DELAY_MS,
          timeoutMs: deadlineMs,
          deadline: healthDeadline,
          deadlineOutcome: "snapshot",
          requireChannelHealth: checkChannels,
          env: context.env,
          supervisorKeepsAlive: process.platform === "darwin",
          signal: getAsyncWorkSignal(),
        }),
      healthDeadline.signal,
    ).finally(() => healthDeadline.dispose()),
    waitForGatewayHttpReadiness({
      requireChannelHealth: checkChannels,
      config: context.config,
      port,
      attempts,
      deadlineAt,
      delayMs: DEFAULT_RESTART_HEALTH_DELAY_MS,
      signal: getAsyncWorkSignal(),
    }),
  ]);
  if (
    health.healthy &&
    readiness.healthz === 200 &&
    (readiness.readyz === 200 || (!checkChannels && readiness.coreReady === true))
  ) {
    return;
  }
  warnings.push(...renderRestartDiagnostics(health));
  warnings.push(
    `Gateway HTTP readiness: /healthz=${readiness.healthz ?? "unreachable"}; ` +
      `/readyz=${readiness.readyz ?? "unreachable"}.`,
  );
  if (health.waitOutcome === "still-starting") {
    fail(
      formatGatewayRestartFailure({
        health,
        port,
        defaultTimeoutSeconds: Math.round(deadlineMs / 1000),
      }).failMessage,
      [formatCliCommand("openclaw gateway status --deep")],
      "still-starting",
    );
    return;
  }
  // Health can fail well before the deadline; only a spent deadline is a timeout.
  const timedOut = health.healthy || health.waitOutcome === "timeout";
  fail(
    timedOut
      ? `Gateway start timed out after ${Math.round(deadlineMs / 1000)}s waiting for /healthz and /readyz.`
      : formatGatewayRestartFailure({
          health,
          port,
          defaultTimeoutSeconds: Math.round(deadlineMs / 1000),
          action: "start",
        }).failMessage,
    [formatCliCommand("openclaw gateway status --deep"), formatCliCommand("openclaw doctor")],
  );
}
