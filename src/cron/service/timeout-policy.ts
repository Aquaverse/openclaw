/** Resolves cron job wall-clock timeout policy. */
import { finiteSecondsToTimerSafeMilliseconds } from "@openclaw/normalization-core/number-coercion";
import { CRON_JOB_EXECUTION_TIMEOUT_ERROR } from "../execution-error-constants.js";
import type { CronJob } from "../types.js";

/**
 * Maximum wall-clock time for a single job execution. Acts as a safety net
 * on top of per-provider/per-agent timeouts to prevent one stuck job from
 * wedging the entire cron lane.
 */
const DEFAULT_JOB_TIMEOUT_MS = 10 * 60_000; // 10 minutes

/**
 * Agent turns can legitimately run much longer than generic cron jobs.
 * Use a larger safety ceiling when no explicit timeout is set.
 */
export const AGENT_TURN_SAFETY_TIMEOUT_MS = 20 * 60_000; // 20 minutes

/** Resolves the wall-clock timeout for a cron job, including explicit detached-run overrides. */
export function resolveCronJobTimeoutMs(job: CronJob): number | undefined {
  const configuredTimeoutMs =
    (job.payload.kind === "agentTurn" ||
      job.payload.kind === "command" ||
      job.payload.kind === "script") &&
    typeof job.payload.timeoutSeconds === "number"
      ? (finiteSecondsToTimerSafeMilliseconds(job.payload.timeoutSeconds) ?? 0)
      : undefined;
  if (configuredTimeoutMs === undefined) {
    return job.payload.kind === "agentTurn" ? AGENT_TURN_SAFETY_TIMEOUT_MS : DEFAULT_JOB_TIMEOUT_MS;
  }
  return configuredTimeoutMs <= 0 ? undefined : configuredTimeoutMs;
}

/** Adds the saved override and safe recovery action to an agent-turn execution timeout. */
export function describeCronJobExecutionTimeout(job: CronJob, reason: string): string {
  const configuredTimeoutSeconds =
    job.payload.kind === "agentTurn" &&
    typeof job.payload.timeoutSeconds === "number" &&
    job.payload.timeoutSeconds > 0 &&
    job.payload.timeoutSeconds * 1_000 < AGENT_TURN_SAFETY_TIMEOUT_MS &&
    (reason === CRON_JOB_EXECUTION_TIMEOUT_ERROR ||
      reason.startsWith(`${CRON_JOB_EXECUTION_TIMEOUT_ERROR} `))
      ? job.payload.timeoutSeconds
      : undefined;
  return configuredTimeoutSeconds === undefined
    ? reason
    : `${reason}; this job reached its saved ${configuredTimeoutSeconds}-second timeout. Clear Timeout in the automation editor to use the 20-minute default for the next scheduled run; do not immediately retry because external actions may already have completed.`;
}
