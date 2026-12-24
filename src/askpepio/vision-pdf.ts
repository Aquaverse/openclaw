import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { parseInboundMediaUri } from "../media/inbound-media-uri.js";
import type { MediaFact } from "../media/media-facts.js";
import { readMediaBuffer } from "../media/store.js";

type PdfFile = { type: "file"; file: { filename: string; file_data: string } };

// Only admitted inbound media can supply bytes. Never dereference prompt text,
// arbitrary workspace paths, remote URLs, history or quoted attachments.
export async function prepareVisionPdfs(
  media: readonly MediaFact[],
  maxBytes: number,
  signal: AbortSignal,
) {
  const files: PdfFile[] = [];
  let remaining = maxBytes;
  for (const fact of media) {
    if (
      fact.contentType !== "application/pdf" ||
      fact.source ||
      !fact.url?.startsWith("media://inbound/")
    ) {
      continue;
    }
    const ref = parseInboundMediaUri(fact.url);
    if (!ref) {
      continue;
    }
    signal.throwIfAborted();
    const { buffer } = await readMediaBuffer(ref.id, "inbound", remaining);
    signal.throwIfAborted();
    if (!buffer.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
      throw new Error("Invalid PDF attachment");
    }
    remaining -= buffer.byteLength;
    files.push({
      type: "file",
      file: {
        filename: "document-" + (files.length + 1) + ".pdf",
        file_data: "data:application/pdf;base64," + buffer.toString("base64"),
      },
    });
  }
  return (payload: Record<string, unknown>) => {
    if (!files.length) {
      return;
    }
    const messages: unknown[] = Array.isArray(payload.messages) ? payload.messages : [];
    const index = messages.findLastIndex((row) => isRecord(row) && row.role === "user");
    const message = messages[index];
    if (
      !isRecord(message) ||
      !(typeof message.content === "string" || Array.isArray(message.content))
    ) {
      throw new Error("Missing PDF user message");
    }
    const content: unknown[] =
      typeof message.content === "string"
        ? [{ type: "text", text: message.content }]
        : message.content;
    if (content.includes(files[0])) {
      return;
    }
    payload.messages = messages.with(index, { ...message, content: [...content, ...files] });
  };
}
