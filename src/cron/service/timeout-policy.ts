/** Resolves cron job wall-clock timeout policy. */
import { finiteSecondsToTimerSafeMilliseconds } from "@openclaw/normalization-core/number-coercion";
import { isCronExecutionTimeoutErrorText } from "../execution-error-constants.js";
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
export const AGENT_TURN_SAFETY_TIMEOUT_MS = 60 * 60_000; // 60 minutes
/** Product-facing Agent tool creations save this budget explicitly instead of changing the core default. */
export const AGENT_TURN_RECOMMENDED_TIMEOUT_SECONDS = 20 * 60;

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

/** Identifies a short saved execution budget reached by this run. Setup has its own watchdogs. */
export function resolveShortCronExecutionTimeoutSeconds(
  job: CronJob,
  reason: string | undefined,
): number | undefined {
  return job.payload.kind === "agentTurn" &&
    typeof job.payload.timeoutSeconds === "number" &&
    job.payload.timeoutSeconds > 0 &&
    job.payload.timeoutSeconds < AGENT_TURN_RECOMMENDED_TIMEOUT_SECONDS &&
    isCronExecutionTimeoutErrorText(reason)
    ? job.payload.timeoutSeconds
    : undefined;
}

/** Adds the saved override and safe recovery action to an agent-turn execution timeout. */
export function describeCronJobExecutionTimeout(job: CronJob, reason: string): string {
  const configuredTimeoutSeconds = resolveShortCronExecutionTimeoutSeconds(job, reason);
  return configuredTimeoutSeconds === undefined
    ? reason
    : `${reason}; this job reached its saved ${configuredTimeoutSeconds}-second timeout. Set Timeout to ${AGENT_TURN_RECOMMENDED_TIMEOUT_SECONDS} seconds (20 minutes) for the next scheduled run; do not immediately retry because external actions may already have completed.`;
}
