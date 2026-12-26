import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { isAutomationsToolName } from "../agents/tools/automations-tool-name.js";
import { DEFAULT_PROACTIVE_PROMPT } from "../cron/default-proactive-prompt.js";
import {
  isCronExecutionInputProvenance,
  normalizeInputProvenance,
} from "../sessions/input-provenance.js";
import {
  hideScheduledNestedActivity,
  NESTED_TOOL_ACTIVITY_CUSTOM_TYPE,
} from "../sessions/nested-tool-activity.js";
import { readSessionTranscriptRunId } from "../sessions/transcript-events.js";

// Older builds hid cron inputs and parent calls, but persisted their nested tools as visible.
// Only associate a legacy run with the built-in prompt, never with a tool or job name alone.
function isMaintenanceInput(
  row: Record<string, unknown>,
  source: ReturnType<typeof normalizeInputProvenance>,
) {
  if (!isCronExecutionInputProvenance(source)) {
    return false;
  }
  if (source?.maintenance) {
    return true;
  }
  if (!source?.jobId || row.display !== false || typeof row.content !== "string") {
    return false;
  }
  const prefix = `[cron:${source.jobId} `;
  if (!row.content.startsWith(prefix)) {
    return false;
  }
  const end = row.content.indexOf("] ", prefix.length);
  const name = row.content.slice(prefix.length, end);
  return (
    /^(?:heartbeat-[\w-]+|Proactive check \([\w-]+\))$/.test(name) &&
    row.content.startsWith(DEFAULT_PROACTIVE_PROMPT, end + 2)
  );
}

export function filterMaintenanceHistory(rows: unknown[]) {
  let scheduled = false;
  let maintenance = false;
  let runId: string | undefined;
  let filtered: unknown[] | undefined;
  for (const [index, message] of rows.entries()) {
    const row = asOptionalRecord(message);
    if (row?.role === "user") {
      const source = normalizeInputProvenance(row.provenance);
      maintenance = isMaintenanceInput(row, source);
      scheduled = maintenance || (row.display === false && isCronExecutionInputProvenance(source));
      runId = undefined;
    }
    if (scheduled && row?.role === "assistant" && row.display === false) {
      runId ??= readSessionTranscriptRunId(row);
    }
    const hiddenParent =
      row?.display === false &&
      (row.role === "toolResult" || (row.role === "assistant" && row.stopReason === "toolUse"));
    if (
      runId &&
      ((hiddenParent && readSessionTranscriptRunId(row) === runId) ||
        (asOptionalRecord(row?.details)?.runId === runId &&
          hideScheduledNestedActivity(row, maintenance)))
    ) {
      filtered ??= rows.slice(0, index);
      continue;
    }
    filtered?.push(message);
  }
  return filtered ?? rows;
}

// A page can start between the hidden scheduled prompt and its nested tools.
// Read context before deciding ownership. Never drop an uncorrelated user tool.
export function startsInsideAutomation(rows: unknown[]) {
  for (const message of rows) {
    const row = asOptionalRecord(message);
    if (row?.role === "user") {
      return false;
    }
    if (
      row?.customType === NESTED_TOOL_ACTIVITY_CUSTOM_TYPE &&
      row.display === true &&
      isAutomationsToolName(String(asOptionalRecord(row.details)?.toolName))
    ) {
      return true;
    }
  }
  return false;
}
