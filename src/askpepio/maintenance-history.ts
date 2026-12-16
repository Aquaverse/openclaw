import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { DEFAULT_PROACTIVE_PROMPT } from "../cron/default-proactive-prompt.js";
import {
  isCronExecutionInputProvenance,
  normalizeInputProvenance,
} from "../sessions/input-provenance.js";
import { NESTED_TOOL_ACTIVITY_CUSTOM_TYPE } from "../sessions/nested-tool-activity.js";
import { readSessionTranscriptRunId } from "../sessions/transcript-events.js";

// Older builds hid cron inputs and parent calls, but persisted their nested tools as visible.
// Only associate a legacy run with the built-in prompt, never with a tool or job name alone.
function isMaintenanceInput(row: Record<string, unknown>) {
  const source = normalizeInputProvenance(row.provenance);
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
  let maintenance = false;
  let runId: string | undefined;
  let filtered: unknown[] | undefined;
  for (const [index, message] of rows.entries()) {
    const row = asOptionalRecord(message);
    if (row?.role === "user") {
      maintenance = isMaintenanceInput(row);
      runId = undefined;
    }
    if (maintenance && row?.role === "assistant" && row.display === false) {
      runId ??= readSessionTranscriptRunId(row);
    }
    const hiddenParent =
      row?.display === false &&
      (row.role === "toolResult" || (row.role === "assistant" && row.stopReason === "toolUse"));
    if (
      runId &&
      ((hiddenParent && readSessionTranscriptRunId(row) === runId) ||
        (row?.customType === NESTED_TOOL_ACTIVITY_CUSTOM_TYPE &&
          asOptionalRecord(row.details)?.runId === runId))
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
      asOptionalRecord(row.details)?.toolName === "automations"
    ) {
      return true;
    }
  }
  return false;
}
