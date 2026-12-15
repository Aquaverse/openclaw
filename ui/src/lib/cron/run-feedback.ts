import { readCronJobNotFoundError } from "../../../../packages/gateway-protocol/src/gateway-error-details.ts";
import type { CronRunResult } from "../../api/types.ts";
import { t } from "../../i18n/index.ts";
import { registerCronEnglish } from "../../i18n/locales/en-cron.ts";
import { isGatewayAccessDeniedError } from "../gateway-errors.ts";
import type { CronState } from "./types.ts";

registerCronEnglish();

const NOT_STARTED_MESSAGES = new Map([
  ["already-running", "cron.runNotStarted.alreadyRunning"],
  ["invalid-spec", "cron.runNotStarted.invalidSpec"],
  ["stopped", "cron.runNotStarted.stopped"],
]);

// The job is fine and the request was answered; every other reason needs the operator.
const NOTICE_REASONS = new Set(["already-running"]);

export function isCronRunNotStartedNotice(result: CronRunResult): boolean {
  return "reason" in result && NOTICE_REASONS.has(result.reason);
}

export function cronRunNotStartedMessage(result: CronRunResult): string {
  return t(
    ("reason" in result && NOT_STARTED_MESSAGES.get(result.reason)) || "cron.runNotStarted.unknown",
  );
}

/** Hidden and removed jobs intentionally have the same lookup result. */
export function cronLookupMessage(error: unknown): string | null {
  if (readCronJobNotFoundError(error)) return t("cron.jobUnavailable");
  if (isGatewayAccessDeniedError(error)) return t("cron.jobAccessDenied");
  return null;
}

export function retireQueuedRun(state: CronState, jobId: string, runId: string | undefined) {
  if (runId && state.cronAwaitingRunAck?.jobId === jobId) {
    state.cronAwaitingRunAck.observed.add(runId);
  }
  const queued = state.cronQueuedRun;
  if (queued && queued.jobId === jobId && queued.runId === runId) {
    if (state.cronNotice === queued.notice) state.cronNotice = null;
    state.cronQueuedRun = undefined;
  }
}
