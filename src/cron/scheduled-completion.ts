import type { ReplyPayload } from "../auto-reply/types.js";
import { logInfo } from "../logger.js";
import { isScheduledAcknowledgement } from "./scheduled-acknowledgement.js";
import { missingQueries, type ScheduledCheck } from "./scheduled-query.js";

// Both isolated jobs and jobs attached to existing conversations must pass this
// boundary before publishing a result or advancing their last meaningful result.
export function scheduledCompletionError(params: {
  runId: string;
  check?: ScheduledCheck;
  goal: string;
  text?: string;
  payloads: ReplyPayload[];
  recorded: boolean;
  sent?: boolean;
  pending: boolean;
}): string | undefined {
  const missing = missingQueries(params.check);
  const ack =
    !params.recorded &&
    !params.sent &&
    params.payloads.length <= 1 &&
    !params.payloads.some((payload) => payload.mediaUrl || payload.mediaUrls?.length) &&
    isScheduledAcknowledgement(params.text, params.goal);
  if (params.check?.required.length || ack) {
    logInfo(
      `[cron-check] runId=${params.runId} calls=${params.check?.calls ?? 0} missing=${missing.join(",") || "none"} ack=${ack} retry=${params.check?.retry ?? "none"} pending=${params.pending}`,
    );
  }
  if (params.pending) {
    return undefined;
  }
  if (ack) {
    return "Scheduled task acknowledged instructions without a result. Check the run history before retrying.";
  }
  if (missing.length) {
    return `Scheduled check blocked: no verified current-run lookup (${missing.join(", ")}). Check access and run history before retrying.`;
  }
  return undefined;
}
