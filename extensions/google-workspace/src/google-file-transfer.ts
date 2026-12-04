import { randomUUID } from "node:crypto";
import {
  readMediaBuffer,
  saveMediaBuffer,
  saveMediaStream,
  type SavedMedia,
} from "openclaw/plugin-sdk/media-store";
import { wrapExternalContent } from "openclaw/plugin-sdk/security-runtime";
import { textResult } from "openclaw/plugin-sdk/tool-results";
import { guardedGoogleJson, withGuardedGoogleResponse } from "./oauth.js";
import { externalJsonResult } from "./tool-utils.js";
import { driveApiJson } from "./workspace-api.js";

const CONVERSATION_MEDIA_SUBDIR = "inbound";
const GOOGLE_FILE_MAX_BYTES = 25 * 1024 * 1024;
const GMAIL_ATTACHMENT_JSON_MAX_BYTES = Math.ceil((GOOGLE_FILE_MAX_BYTES * 4) / 3) + 64 * 1024;
const GOOGLE_NATIVE_MIME_PREFIX = "application/vnd.google-apps.";

function attachmentName(value: string): string {
  let cleaned = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    const next = codePoint <= 31 || codePoint === 127 ? " " : character;
    if (cleaned.length + next.length > 255) {
      break;
    }
    cleaned += next;
  }
  cleaned = cleaned.trim();
  return cleaned || "download";
}

function downloadedAttachmentResult(params: {
  saved: SavedMedia;
  name: string;
  mimeType: string;
  identifiers: Record<string, string>;
}) {
  const mimeType = params.saved.contentType ?? params.mimeType;
  const attachment = {
    type: "file" as const,
    path: params.saved.path,
    name: params.name,
    mimeType,
    sizeBytes: params.saved.size,
  };
  const details = {
    ...params.identifiers,
    name: params.name,
    mimeType,
    sizeBytes: params.saved.size,
    mediaId: params.saved.id,
    media: { attachments: [attachment] },
  };
  return textResult(
    wrapExternalContent(`Downloaded ${params.name} (${params.saved.size} bytes, ${mimeType}).`, {
      source: "unknown",
    }),
    details,
  );
}

async function* responseChunks(response: Response, signal?: AbortSignal) {
  if (!response.body) {
    throw new Error("Google Drive returned an empty download response");
  }
  const reader = response.body.getReader();
  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      if (value.byteLength > 0) {
        yield value;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function downloadDriveBinary(params: {
  accessToken: string;
  fileId: string;
  signal?: AbortSignal;
  assertInvocationCurrent: () => void;
}) {
  const fields = new URLSearchParams({ fields: "id,name,mimeType,size" });
  const metadata = await driveApiJson<Record<string, unknown>>({
    accessToken: params.accessToken,
    path: `files/${encodeURIComponent(params.fileId)}?${fields}`,
    auditContext: "google-workspace.drive.files.download.metadata",
  });
  const name = attachmentName(typeof metadata.name === "string" ? metadata.name : "download");
  const mimeType =
    typeof metadata.mimeType === "string" ? metadata.mimeType : "application/octet-stream";
  if (mimeType.startsWith(GOOGLE_NATIVE_MIME_PREFIX)) {
    throw new Error(
      "Google Docs, Sheets, and other Google-native files cannot be downloaded as raw binary. Use the matching Google Docs or Sheets tool, or export the file to a binary format first.",
    );
  }
  const declaredSize =
    typeof metadata.size === "string" && /^\d+$/u.test(metadata.size)
      ? Number(metadata.size)
      : undefined;
  if (declaredSize !== undefined && declaredSize > GOOGLE_FILE_MAX_BYTES) {
    throw new Error(`Google Drive file exceeds the ${GOOGLE_FILE_MAX_BYTES}-byte download limit`);
  }
  params.assertInvocationCurrent();
  return await withGuardedGoogleResponse(
    {
      url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(params.fileId)}?alt=media`,
      hostname: "www.googleapis.com",
      auditContext: "google-workspace.drive.files.download",
      serviceLabel: "Google Drive",
      init: {
        headers: {
          Authorization: `Bearer ${params.accessToken}`,
          Accept: "application/octet-stream",
        },
        signal: params.signal,
      },
    },
    async (response) => {
      const contentLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(contentLength) && contentLength > GOOGLE_FILE_MAX_BYTES) {
        throw new Error(
          `Google Drive file exceeds the ${GOOGLE_FILE_MAX_BYTES}-byte download limit`,
        );
      }
      const saved = await saveMediaStream(
        responseChunks(response, params.signal),
        response.headers.get("content-type") ?? mimeType,
        CONVERSATION_MEDIA_SUBDIR,
        GOOGLE_FILE_MAX_BYTES,
        name,
        name,
        { assertCommitAllowed: params.assertInvocationCurrent, durable: true },
      );
      params.assertInvocationCurrent();
      return downloadedAttachmentResult({
        saved,
        name,
        mimeType,
        identifiers: { fileId: params.fileId },
      });
    },
  );
}

export async function uploadDriveBinary(params: {
  accessToken: string;
  sourceMediaId: string;
  name: string;
  mimeType?: string;
  parentId?: string;
  signal?: AbortSignal;
  assertInvocationCurrent: () => void;
}) {
  params.assertInvocationCurrent();
  const source = await readMediaBuffer(params.sourceMediaId, "inbound", GOOGLE_FILE_MAX_BYTES);
  params.assertInvocationCurrent();
  const name = attachmentName(params.name);
  const mimeType = params.mimeType ?? "application/octet-stream";
  if (!/^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/u.test(mimeType)) {
    throw new Error("mimeType must be a valid media type such as application/pdf");
  }
  const boundary = `ask-pepio-${randomUUID()}`;
  const metadata = JSON.stringify({
    name,
    ...(params.parentId ? { parents: [params.parentId] } : {}),
  });
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
      "utf8",
    ),
    source.buffer,
    Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"),
  ]);
  const result = await guardedGoogleJson<Record<string, unknown>>({
    url: `https://www.googleapis.com/upload/drive/v3/files?${new URLSearchParams({
      uploadType: "multipart",
      fields: "id,name,mimeType,parents,createdTime,modifiedTime,size,webViewLink",
    })}`,
    hostname: "www.googleapis.com",
    auditContext: "google-workspace.drive.files.upload",
    serviceLabel: "Google Drive",
    init: {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        Accept: "application/json",
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
      signal: params.signal,
    },
  });
  params.assertInvocationCurrent();
  return externalJsonResult(result);
}

export async function downloadGmailAttachment(params: {
  accessToken: string;
  messageId: string;
  attachmentId: string;
  filename: string;
  mimeType: string;
  signal?: AbortSignal;
  assertInvocationCurrent: () => void;
}) {
  const payload = await guardedGoogleJson<{ data?: string; size?: number }>({
    url: `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(params.messageId)}/attachments/${encodeURIComponent(params.attachmentId)}`,
    hostname: "gmail.googleapis.com",
    auditContext: "google-workspace.gmail.attachment.download",
    serviceLabel: "Gmail",
    maxBytes: GMAIL_ATTACHMENT_JSON_MAX_BYTES,
    init: {
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        Accept: "application/json",
      },
      signal: params.signal,
    },
  });
  if (typeof payload.size === "number" && payload.size > GOOGLE_FILE_MAX_BYTES) {
    throw new Error(`Gmail attachment exceeds the ${GOOGLE_FILE_MAX_BYTES}-byte download limit`);
  }
  if (typeof payload.data !== "string") {
    throw new Error("Gmail attachment response did not include content");
  }
  const buffer = Buffer.from(payload.data, "base64url");
  if (buffer.byteLength > GOOGLE_FILE_MAX_BYTES) {
    throw new Error(`Gmail attachment exceeds the ${GOOGLE_FILE_MAX_BYTES}-byte download limit`);
  }
  const name = attachmentName(params.filename);
  const saved = await saveMediaBuffer(
    buffer,
    params.mimeType,
    CONVERSATION_MEDIA_SUBDIR,
    GOOGLE_FILE_MAX_BYTES,
    name,
    name,
    { assertCommitAllowed: params.assertInvocationCurrent },
  );
  params.assertInvocationCurrent();
  return downloadedAttachmentResult({
    saved,
    name,
    mimeType: params.mimeType,
    identifiers: { messageId: params.messageId, attachmentId: params.attachmentId },
  });
}
