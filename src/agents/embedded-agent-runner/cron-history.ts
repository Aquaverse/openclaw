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
  if (ranges.length <= 8) {
    return messages;
  }
  const keep = 5 + ((ranges.length - 5) % 4);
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
  return result.concat(messages.slice(from));
}
