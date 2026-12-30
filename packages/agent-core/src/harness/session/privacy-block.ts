import type { AgentMessage } from "../../types.js";
import type { SessionTreeEntry } from "../types.js";

// The proxy serializes these image rejections with a numeric code and a stable message.
// Keep free-form provider diagnostics and transient OCR failures in ordinary error handling.
export function imageRejection(raw: unknown, code?: unknown) {
  if (typeof raw !== "string") {
    return undefined;
  }
  const text = raw.trim();
  const reason =
    /^(?:HTTP )?422:? (\w+)(?:; Retry-After: \d+ seconds)?$/u.exec(text)?.[1] ??
    (code === "422" || code === 422 ? text : undefined);
  switch (reason) {
    case "attachment_credential":
    case "no_image_text":
    case "invalid_image_text":
      return reason;
    default:
      return undefined;
  }
}

export function isPrivacyBlockError(raw: unknown, code?: unknown): boolean {
  // Older gateways returned a numeric code. The SDK may append a retry hint.
  return (
    code === "privacy_blocked" ||
    imageRejection(raw, code) !== undefined ||
    (typeof raw === "string" &&
      /^(?:HTTP )?403:? privacy_blocked(?:; Retry-After: \d+ seconds)?$/u.test(raw.trim()))
  );
}

export function isPrivacyBlockedAssistant(message: AgentMessage): boolean {
  return (
    message.role === "assistant" &&
    message.stopReason === "error" &&
    isPrivacyBlockError(message.errorMessage, message.errorCode)
  );
}

function blockedItems<T>(
  items: readonly T[],
  read: (item: T) => AgentMessage | undefined,
  resetsTurn?: (item: T) => boolean,
) {
  let blocked: Set<T> | undefined;
  let start: number | undefined;
  let continuing = false;
  for (const [index, item] of items.entries()) {
    const message = read(item);
    if (
      message?.role === "toolResult" ||
      (message?.role === "assistant" &&
        (message.stopReason === "toolUse" ||
          (message.stopReason === "stop" && message.endTurn === false)))
    ) {
      // History may start mid-turn. Steering input during a continuation belongs to that turn.
      start ??= index;
      continuing = true;
    } else if (message?.role === "user" && !continuing) {
      start = index;
    } else if (
      message?.role === "assistant" ||
      message?.role === "compactionSummary" ||
      message?.role === "branchSummary" ||
      resetsTurn?.(item)
    ) {
      if (message && isPrivacyBlockedAssistant(message)) {
        blocked ??= new Set<T>();
        for (const rejected of items.slice(start ?? index, index + 1)) {
          blocked.add(rejected);
        }
      }
      start = undefined;
      continuing = false;
    }
  }
  return blocked;
}

export function omitPrivacyBlockedTurns(messages: AgentMessage[]): AgentMessage[] {
  const blocked = blockedItems(messages, (message) => message);
  return blocked ? messages.filter((message) => !blocked.has(message)) : messages;
}

export function privacyBlockedEntries(
  entries: readonly SessionTreeEntry[],
  project: (entry: SessionTreeEntry) => AgentMessage | undefined,
) {
  return blockedItems(
    entries,
    (entry) => (entry.type === "message" ? project(entry) : undefined),
    (entry) => entry.type === "reset" || entry.type === "branch_summary",
  );
}
