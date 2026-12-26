import { toolRecord } from "./tool-utils.js";

function decodeBody(data: unknown): string | undefined {
  if (typeof data !== "string" || !data) {
    return undefined;
  }
  return Buffer.from(data, "base64url").toString("utf8");
}

function htmlToText(value: string): string {
  return value
    .replace(/<(?:br\s*\/?|\/p|\/div|\/li)>/giu, "\n")
    .replace(/<li(?:\s[^>]*)?>/giu, "- ")
    .replace(/<[^>]+>/gu, "")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function flattenMimeParts(value: unknown): Record<string, unknown>[] {
  const part = toolRecord(value);
  const children = Array.isArray(part.parts) ? part.parts.flatMap(flattenMimeParts) : [];
  return [part, ...children];
}

export function projectGmailMessage(value: unknown): Record<string, unknown> {
  const message = toolRecord(value);
  const payload = toolRecord(message.payload);
  const headers = Array.isArray(payload.headers)
    ? Object.fromEntries(
        payload.headers.flatMap((item) => {
          const header = toolRecord(item);
          return typeof header.name === "string" && typeof header.value === "string"
            ? [[header.name.toLowerCase(), header.value]]
            : [];
        }),
      )
    : {};
  const parts = flattenMimeParts(payload);
  const plainPart = parts.find(
    (part) =>
      part.mimeType === "text/plain" && decodeBody(toolRecord(part.body).data) !== undefined,
  );
  const htmlPart = parts.find(
    (part) => part.mimeType === "text/html" && decodeBody(toolRecord(part.body).data) !== undefined,
  );
  const plainBody = plainPart ? decodeBody(toolRecord(plainPart.body).data) : undefined;
  const htmlBody = htmlPart ? decodeBody(toolRecord(htmlPart.body).data) : undefined;
  const projectedBody = plainBody ?? (htmlBody ? htmlToText(htmlBody) : undefined);
  const body =
    projectedBody && projectedBody.length > 200_000
      ? projectedBody.slice(0, 200_000)
      : projectedBody;
  const attachments = parts
    .flatMap((part) => {
      const partBody = toolRecord(part.body);
      if (typeof partBody.attachmentId !== "string") {
        return [];
      }
      return [
        {
          filename: typeof part.filename === "string" ? part.filename : "",
          mimeType: typeof part.mimeType === "string" ? part.mimeType : "application/octet-stream",
          attachmentId: partBody.attachmentId,
          ...(typeof partBody.size === "number" ? { size: partBody.size } : {}),
        },
      ];
    })
    .slice(0, 100);
  return {
    id: message.id,
    threadId: message.threadId,
    labelIds: message.labelIds,
    snippet: message.snippet,
    internalDate: message.internalDate,
    headers,
    body,
    bodyFormat:
      plainBody !== undefined ? "text/plain" : htmlBody !== undefined ? "text/html" : undefined,
    bodyTruncated: projectedBody ? projectedBody.length > 200_000 : false,
    attachments,
  };
}

/** Import and untrash do not guarantee inbox delivery. Only report labels Gmail returned. */
export function gmailPlacement(message: Record<string, unknown>) {
  const labels = message.labelIds;
  if (!Array.isArray(labels) || !labels.every((label) => typeof label === "string")) {
    return { ...message, location: "unknown" };
  }
  for (const label of ["TRASH", "SPAM", "INBOX"]) {
    if (labels.includes(label)) {
      return { ...message, location: label.toLowerCase() };
    }
  }
  return { ...message, location: "outside_inbox" };
}
