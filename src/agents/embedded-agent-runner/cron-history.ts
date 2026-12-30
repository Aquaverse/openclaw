import {
  isCronExecutionInputProvenance,
  normalizeInputProvenance,
  type InputProvenance,
} from "../../sessions/input-provenance.js";
import type { AgentMessage } from "../runtime/index.js";

// Project only recurring execution turns. Never rewrite the transcript, announcements,
// human instructions, other jobs, or the in-flight turn (including a transport retry).
export function projectCronHistory(
  messages: AgentMessage[],
  input?: InputProvenance,
  prompt = "",
): AgentMessage[] {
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
  const keep = hasBaseline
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
  // Prior schema dumps are stale. Preserve call pairing and all actual lookup/write results.
  let eligible = false;
  for (const [index, row] of result.entries()) {
    if (row.role === "user") {
      const source = normalizeInputProvenance("provenance" in row ? row.provenance : undefined);
      eligible =
        (hasBaseline && (!source || source.kind === "external_user")) ||
        (isCronExecutionInputProvenance(source) &&
          !source?.maintenance &&
          source?.jobId === input.jobId &&
          Boolean(source?.runId) &&
          source?.runId !== input.runId);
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
