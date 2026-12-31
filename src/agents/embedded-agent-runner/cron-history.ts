import {
  isCronExecutionInputProvenance,
  normalizeInputProvenance,
  type InputProvenance,
} from "../../sessions/input-provenance.js";
import type { AgentMessage } from "../runtime/index.js";
import { isEmptyMaintenance } from "./run/scheduled-tool-plan.js";

// Project only recurring execution turns. Never rewrite the transcript, announcements,
// human instructions, other jobs, or the in-flight turn (including a transport retry).
export function projectCronHistory(
  messages: AgentMessage[],
  input?: InputProvenance,
  prompt = "",
  readOnlyLookup = false,
  continuation = false,
): AgentMessage[] {
  if (!continuation && input?.maintenance && isEmptyMaintenance(input, prompt)) {
    // Empty ticks share the main transcript. Keep whole turns, not a message
    // suffix that could orphan a tool result. Never evict the live execution.
    let chats = 0;
    let ticks = 0;
    let end = messages.length;
    const turns: AgentMessage[][] = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const row = messages[i]!;
      if (row.role !== "user") {
        continue;
      }
      const source = normalizeInputProvenance("provenance" in row ? row.provenance : undefined);
      const execution = isCronExecutionInputProvenance(source);
      const tick = execution && source?.maintenance && source.jobId === input.jobId;
      if (tick ? source?.runId === input.runId || ticks++ < 2 : execution || chats++ < 4) {
        turns.push(messages.slice(i, end));
      }
      end = i;
    }
    if (chats <= 4 && ticks <= 2) {
      return messages;
    }
    return [...messages.slice(0, end), ...turns.toReversed().flat()];
  }
  if (
    !isCronExecutionInputProvenance(input) ||
    input?.maintenance ||
    !input?.jobId ||
    !input.runId
  ) {
    return messages;
  }
  const ranges: [number, number][] = [];
  let end = messages.length;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== "user") {
      continue;
    }
    const source = normalizeInputProvenance(
      "provenance" in message ? message.provenance : undefined,
    );
    if (
      isCronExecutionInputProvenance(source) &&
      !source?.maintenance &&
      source?.jobId === input.jobId &&
      source.runId &&
      source.runId !== input.runId
    ) {
      ranges.push([i, end]);
    }
    end = i;
  }
  // Drop in batches to keep a stable prompt prefix between trims.
  // A full scratch snapshot is already supplied by appendCronJobScratchPrompt.
  // Leave the longer window intact on missing/shortened snapshots.
  const hasBaseline =
    /\nAutomation scratch \(revision \d+\):\n\S/u.test(prompt) &&
    !prompt.includes("[Scratch shortened for this prompt;");
  if (!hasBaseline && !ranges.length) {
    return messages;
  }
  // For a fresh read-only lookup the current scratch and most recent execution
  // carry the comparison baseline. Recovery and mixed jobs use the longer window.
  const compact = readOnlyLookup && hasBaseline && ranges.length > 0;
  const keep = compact
    ? 1
    : hasBaseline
      ? 2 + (ranges.length % 2)
      : ranges.length <= 8
        ? ranges.length
        : 5 + ((ranges.length - 5) % 4);
  const result: AgentMessage[] = [];
  let from = 0;
  for (let i = ranges.length - 1; i >= keep; i--) {
    const [start, stop] = ranges[i]!;
    for (let j = from; j < start; j++) {
      result.push(messages[j]!);
    }
    for (let j = start + 1; j < stop; j++) {
      const message = messages[j]!;
      if (message.role !== "assistant" && message.role !== "toolResult") {
        result.push(message);
      }
    }
    from = stop;
  }
  for (let i = from; i < messages.length; i++) {
    result.push(messages[i]!);
  }
  // The original chat and old restart turns can contain large command outputs.
  // With a full baseline, bound successful text payloads through the previous execution. Keep
  // instructions, final answers, errors, other jobs and live retries verbatim.
  const lastExecution = compact ? result.indexOf(messages[ranges[0]![0]]!) : -1;
  let staleLookup = false;
  // Keep the original call/result pairing for provider replay.
  let eligible = false;
  for (const [index, row] of result.entries()) {
    if (row.role === "user") {
      const source = normalizeInputProvenance("provenance" in row ? row.provenance : undefined);
      staleLookup =
        (index === lastExecution && compact) ||
        (index < lastExecution &&
          (source?.kind === "external_user" ||
            (source?.kind === "internal_system" &&
              source.sourceTool === "restart" &&
              !source.jobId)));
      eligible =
        (hasBaseline && (!source || source.kind === "external_user")) ||
        (isCronExecutionInputProvenance(source) &&
          !source?.maintenance &&
          source?.jobId === input.jobId &&
          Boolean(source?.runId) &&
          source?.runId !== input.runId);
    } else if (
      staleLookup &&
      row.role === "toolResult" &&
      !row.isError &&
      ["exec", "dispatch_action", "github_read", "github_search"].includes(row.toolName) &&
      row.content.every((part) => part.type === "text") &&
      row.content.some((part) => part.type === "text" && part.text.length > 4096)
    ) {
      result[index] = {
        ...row,
        details: undefined,
        content: row.content.map((part) =>
          part.type === "text" && part.text.length > 4096
            ? {
                ...part,
                text:
                  part.text.slice(0, 512) +
                  "\n[Earlier output shortened. Use the automation scratch for comparison.]\n" +
                  part.text.slice(-512),
              }
            : part,
        ),
      };
    } else if (
      eligible &&
      row.role === "toolResult" &&
      row.toolName === "tool_describe" &&
      !row.isError &&
      row.content.some((part) => part.type === "text" && part.text.length > 1024)
    ) {
      result[index] = {
        ...row,
        details: undefined,
        content: [
          {
            type: "text",
            text: "[Historical tool schema omitted. Use tool_describe for the current schema.]",
          },
        ],
      };
    }
  }
  return result.length === messages.length && result.every((row, i) => row === messages[i])
    ? messages
    : result;
}
