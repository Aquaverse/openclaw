import { claimAgentRunContext } from "../../infra/agent-run-registry.js";
import { cronModelTimeout } from "../../shared/cron-model-timeout.js";
import type { ScheduledCheck } from "../scheduled-query.js";
import { isCronOneShotContinuationJob } from "../service/one-shot-schedule.js";
import type { CronJob, CronRunErrorClassification } from "../types.js";

export function claimCronInvocation(
  runId: string,
  context: Parameters<typeof claimAgentRunContext>[1],
  job: CronJob,
  scheduledCheck: ScheduledCheck | undefined,
  assertInvocationCurrent: () => void,
) {
  return claimAgentRunContext(
    runId,
    {
      ...context,
      cronRunsByJobId: new Map([
        [
          job.id,
          {
            scheduledCheck,
            nextCheckEnabled: job.pacing !== undefined || isCronOneShotContinuationJob(job),
            assertCurrent: assertInvocationCurrent,
          },
        ],
      ]),
    },
    {
      trackOwner: true,
      ownsContext: true,
    },
  );
}

// A scheduler retry starts from scratch. Only admit an untouched occurrence after
// the transport has exhausted its one retry. Keep operator-owned jobs enabled.
export function scheduledModelFailure(check?: ScheduledCheck) {
  if (!check?.modelTimeout) {
    return undefined;
  }
  const untouched =
    check.modelTimeout === "exhausted" &&
    !check.replayUnsafe &&
    check.calls === 0 &&
    check.retry === "available";
  const errorClassification: CronRunErrorClassification = {
    kind: "reason",
    reason: "timeout",
    scheduledRecovery: untouched ? "cooldown" : "skip",
  };
  return { error: cronModelTimeout[check.modelTimeout], errorClassification };
}

// A transport disconnect can also surface without an HTTP response. Do not
// replay a timed-out or failed provider turn after a potentially mutating tool.
export function protectScheduledEffects(
  check: ScheduledCheck | undefined,
  classification: CronRunErrorClassification | undefined,
): CronRunErrorClassification | undefined {
  if (check?.replayUnsafe && !classification) {
    // Otherwise the scheduler infers retryability from raw transport text.
    return { kind: "reason", reason: "unknown", scheduledRecovery: "skip" };
  }
  if (classification?.kind !== "reason" || !check) {
    return classification;
  }
  if (check.replayUnsafe) {
    return { ...classification, scheduledRecovery: "skip" };
  }
  // A busy provider often stays unavailable longer than the first retry delay.
  if (
    !classification.scheduledRecovery &&
    check.calls === 0 &&
    check.retry === "available" &&
    (classification.reason === "rate_limit" || classification.reason === "overloaded")
  ) {
    return { ...classification, scheduledRecovery: "cooldown" };
  }
  return classification;
}
