import type { ReplyPayload } from "../auto-reply/types.js";
import type { AutomationResult } from "../infra/agent-run-registry.types.js";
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
  result?: AutomationResult;
  sent?: boolean;
  pending: boolean;
}): string | undefined {
  const missing = missingQueries(params.check);
  const attempted =
    params.check?.required.filter((source) => params.check?.attempted.has(source)) ?? [];
  const ack =
    !params.result &&
    !params.sent &&
    params.payloads.length <= 1 &&
    !params.payloads.some((payload) => payload.mediaUrl || payload.mediaUrls?.length) &&
    isScheduledAcknowledgement(params.text, params.goal);
  if (params.check?.required.length || params.check?.unverifiedSheetWrite || ack) {
    logInfo(
      `[cron-check] runId=${params.runId} calls=${params.check?.calls ?? 0} attempted=${attempted.join(",") || "none"} outcome=${params.result?.outcome ?? "none"} missing=${missing.join(",") || "none"} ack=${ack} retry=${params.check?.retry ?? "none"} pending=${params.pending} unverifiedSheetWrite=${Boolean(params.check?.unverifiedSheetWrite)}`,
    );
  }
  // A reported blocker is a business outcome. It makes no claim of a successful lookup.
  if (
    params.pending ||
    params.result?.outcome === "blocked" ||
    params.result?.outcome === "needs_attention"
  ) {
    return undefined;
  }
  if (params.check?.unverifiedSheetWrite) {
    return "Scheduled check blocked: unverified write (sheets). Check the affected rows before retrying.";
  }
  if (ack) {
    return "Scheduled task acknowledged instructions without a result. Check the run history before retrying.";
  }
  if (missing.some((source) => attempted.includes(source))) {
    return `Scheduled check failed: incomplete or failed lookup (${missing.join(", ")}). Check access and run history before retrying.`;
  }
  if (missing.length) {
    return `Scheduled check blocked: no verified current-run lookup (${missing.join(", ")}). Check access and run history before retrying.`;
  }
  return undefined;
}
