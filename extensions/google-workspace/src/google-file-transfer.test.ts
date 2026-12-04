import { Buffer } from "node:buffer";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  driveApiJson: vi.fn(),
  guardedGoogleJson: vi.fn(),
  readMediaBuffer: vi.fn(),
  saveMediaBuffer: vi.fn(),
  saveMediaStream: vi.fn(),
  withGuardedGoogleResponse: vi.fn(),
}));

vi.mock("openclaw/plugin-sdk/media-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("openclaw/plugin-sdk/media-store")>()),
  readMediaBuffer: mocks.readMediaBuffer,
  saveMediaBuffer: mocks.saveMediaBuffer,
  saveMediaStream: mocks.saveMediaStream,
}));

vi.mock("./oauth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./oauth.js")>()),
  guardedGoogleJson: mocks.guardedGoogleJson,
  withGuardedGoogleResponse: mocks.withGuardedGoogleResponse,
}));

vi.mock("./workspace-api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./workspace-api.js")>()),
  driveApiJson: mocks.driveApiJson,
}));

import {
  downloadDriveBinary,
  downloadGmailAttachment,
  uploadDriveBinary,
} from "./google-file-transfer.js";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.saveMediaBuffer.mockResolvedValue({
    id: "report.pdf---managed",
    path: "/managed/inbound/report.pdf---managed",
    size: 12,
    contentType: "application/pdf",
  });
  mocks.saveMediaStream.mockResolvedValue({
    id: "archive.zip---managed",
    path: "/managed/inbound/archive.zip---managed",
    size: 12,
    contentType: "application/zip",
  });
});

it("streams a Drive binary into managed media and returns a conversation attachment", async () => {
  mocks.driveApiJson.mockResolvedValue({
    id: "drive-file",
    name: "archive.zip",
    mimeType: "application/zip",
    size: "12",
  });
  mocks.withGuardedGoogleResponse.mockImplementationOnce(async (_params, consume) =>
    consume(
      new Response(Buffer.from("archive-data"), {
        headers: { "Content-Type": "application/zip", "Content-Length": "12" },
      }),
    ),
  );
  mocks.saveMediaStream.mockImplementationOnce(async (stream) => {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      if (!(chunk instanceof Uint8Array)) {
        throw new TypeError("expected a binary download chunk");
      }
      chunks.push(Buffer.from(chunk));
    }
    expect(Buffer.concat(chunks).toString("utf8")).toBe("archive-data");
    return {
      id: "archive.zip---managed",
      path: "/managed/inbound/archive.zip---managed",
      size: 12,
      contentType: "application/zip",
    };
  });

  const result = await downloadDriveBinary({
    accessToken: "synthetic-token",
    fileId: "drive-file",
    assertInvocationCurrent() {},
  });

  expect(mocks.saveMediaStream).toHaveBeenCalledWith(
    expect.anything(),
    "application/zip",
    "inbound",
    expect.any(Number),
    "archive.zip",
    "archive.zip",
    expect.objectContaining({ assertCommitAllowed: expect.any(Function) }),
  );
  expect(result.details).toMatchObject({
    fileId: "drive-file",
    mediaId: "archive.zip---managed",
    media: {
      attachments: [
        {
          type: "file",
          path: "/managed/inbound/archive.zip---managed",
          name: "archive.zip",
          mimeType: "application/zip",
          sizeBytes: 12,
        },
      ],
    },
  });
});

it("uploads a Drive binary only from a bounded managed inbound media id", async () => {
  mocks.readMediaBuffer.mockResolvedValue({
    id: "inbound-media",
    path: "/managed/inbound/inbound-media",
    buffer: Buffer.from("pdf-data"),
    size: 8,
  });
  mocks.guardedGoogleJson.mockResolvedValue({
    id: "uploaded-file",
    name: "report.pdf",
    mimeType: "application/pdf",
  });

  await uploadDriveBinary({
    accessToken: "synthetic-token",
    sourceMediaId: "inbound-media",
    name: "report.pdf",
    mimeType: "application/pdf",
    parentId: "reports",
    assertInvocationCurrent() {},
  });

  expect(mocks.readMediaBuffer).toHaveBeenCalledWith(
    "inbound-media",
    "inbound",
    expect.any(Number),
  );
  const request = mocks.guardedGoogleJson.mock.calls[0]?.[0];
  expect(request.url).toContain("/upload/drive/v3/files?uploadType=multipart");
  expect(request.init.headers["Content-Type"]).toMatch(/^multipart\/related; boundary=/u);
  expect(Buffer.isBuffer(request.init.body)).toBe(true);
  expect(request.init.body.toString("utf8")).toContain('"name":"report.pdf"');
  expect(request.init.body.toString("utf8")).toContain('"parents":["reports"]');
  expect(request.init.body.toString("utf8")).toContain("pdf-data");
});

it("decodes Gmail attachment bytes into a named managed conversation attachment", async () => {
  mocks.guardedGoogleJson.mockResolvedValue({
    data: Buffer.from("pdf-data").toString("base64url"),
    size: 8,
  });

  const result = await downloadGmailAttachment({
    accessToken: "synthetic-token",
    messageId: "message-1",
    attachmentId: "attachment-1",
    filename: "report.pdf",
    mimeType: "application/pdf",
    assertInvocationCurrent() {},
  });

  expect(mocks.guardedGoogleJson).toHaveBeenCalledWith(
    expect.objectContaining({
      url: expect.stringContaining(
        "/gmail/v1/users/me/messages/message-1/attachments/attachment-1",
      ),
      maxBytes: expect.any(Number),
    }),
  );
  expect(mocks.saveMediaBuffer).toHaveBeenCalledWith(
    Buffer.from("pdf-data"),
    "application/pdf",
    "inbound",
    expect.any(Number),
    "report.pdf",
    "report.pdf",
    expect.objectContaining({ assertCommitAllowed: expect.any(Function) }),
  );
  expect(result.details).toMatchObject({
    messageId: "message-1",
    attachmentId: "attachment-1",
    mediaId: "report.pdf---managed",
  });
});
