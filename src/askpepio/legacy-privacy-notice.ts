import { asOptionalObjectRecord } from "@openclaw/normalization-core/record-coerce";
import { isAssistantTextContentBlockType } from "../shared/chat-message-content.js";

const heading =
  /^🔒 \*\*(?:隐私保护记录|Privacy protection log|Presidio 脱敏记录)\*\*(?:（仅在此处显示，不会发给模型）| \(shown here only, never sent to the model\))?$/u;
const pair = /^- `[^`\r\n]*` → `[^`\r\n]*`$/u;

function withoutFooter(text: string): string {
  const index = text.lastIndexOf("🔒");
  if (index < 0) {
    return text;
  }
  const prefix = text.slice(0, index);
  const divider = /(?:\r?\n){1,2}---\r?\n$/u.exec(prefix);
  if (!divider) {
    return text;
  }
  const [title, ...rows] = text.slice(index).trimEnd().split(/\r?\n/u);
  if (!title || !heading.test(title) || !rows.length) {
    return text;
  }
  if (/^- … \+\d+$/u.test(rows.at(-1) ?? "")) {
    rows.pop();
  }
  return rows.length && rows.every((row) => pair.test(row)) ? prefix.slice(0, divider.index) : text;
}

function withoutBlockFooter(content: unknown): unknown {
  if (typeof content === "string") {
    return withoutFooter(content);
  }
  if (!Array.isArray(content)) {
    return content;
  }
  const blocks: unknown[] = content;
  const texts = blocks.map((value) => {
    const block = asOptionalObjectRecord(value);
    return block && isAssistantTextContentBlockType(block.type) && typeof block.text === "string"
      ? block.text
      : "";
  });
  if (!texts.some((text) => text.includes("🔒"))) {
    return content;
  }
  const full = texts.join("");
  let remaining = withoutFooter(full).length;
  if (remaining === full.length) {
    return content;
  }
  const cleaned = blocks.slice();
  for (const [i, text] of texts.entries()) {
    const visible = text.slice(0, remaining);
    remaining -= visible.length;
    if (visible !== text) {
      cleaned[i] = { ...asOptionalObjectRecord(blocks[i]), text: visible };
    }
  }
  return cleaned;
}

export function withoutLegacyPrivacyNotice(entry: Record<string, unknown>) {
  let updated: Record<string, unknown> | undefined;
  for (const field of ["text", "content", "openclawDisplayContent"]) {
    const cleaned = withoutBlockFooter(entry[field]);
    if (cleaned !== entry[field]) {
      updated ??= { ...entry };
      updated[field] = cleaned;
    }
  }
  return updated ?? entry;
}
