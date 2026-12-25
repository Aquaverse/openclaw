import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import {
  readPrivacyBlock,
  type PrivacyBlock,
} from "../../packages/gateway-protocol/src/privacy-block.js";

/** The provider fact that ended a run, as the run's error observation classified it. */
export type RunFailureCause = {
  provider: string;
  failoverReason?: string;
  privacyBlock?: PrivacyBlock;
};

/** A diagnostic-only display row owned by the settled run, not a model attempt. */
export type RunFailureNotice = { runId: string; summary: string; cause?: RunFailureCause };

// Provider ids and failover reason codes are short identifiers; anything longer is not one.
const readCauseField = (value: unknown) =>
  typeof value === "string" && value.length <= 120 ? value.trim() || undefined : undefined;

/** Retain only bounded identifiers and validated privacy categories. */
export function readRunFailureCause(value: unknown): RunFailureCause | undefined {
  const source = asOptionalRecord(value);
  const provider = readCauseField(source?.provider);
  const failoverReason = readCauseField(source?.failoverReason);
  const privacyBlock = readPrivacyBlock(source?.privacyBlock);
  return provider
    ? { provider, ...(failoverReason && { failoverReason }), ...(privacyBlock && { privacyBlock }) }
    : undefined;
}

export function readRunFailureNotice(
  message: unknown,
  options?: { audience: "desktop" },
): RunFailureNotice | undefined {
  const notice = asOptionalRecord(asOptionalRecord(message)?.openclawRunError);
  if (
    typeof notice?.runId !== "string" ||
    !notice.runId.trim() ||
    typeof notice.summary !== "string" ||
    !notice.summary.trim()
  ) {
    return undefined;
  }
  const cause = readRunFailureCause(notice.cause);
  const summary =
    options?.audience === "desktop" &&
    typeof notice.desktopSummary === "string" &&
    notice.desktopSummary.trim()
      ? notice.desktopSummary
      : notice.summary;
  return { runId: notice.runId, summary, ...(cause ? { cause } : {}) };
}
