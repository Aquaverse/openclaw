import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { projectGmailMessage } from "./gmail-message.js";
import { encodeGmailMessage } from "./tools.js";

function decodeRawMessage(raw: string): string {
  return Buffer.from(raw, "base64url").toString("utf8");
}

describe("Gmail MIME encoding", () => {
  it("encodes a non-ASCII subject as an RFC 2047 UTF-8 encoded-word", () => {
    const message = decodeRawMessage(
      encodeGmailMessage({
        from: "sender@example.com",
        to: ["recipient@example.com"],
        subject: "测试",
        text: "测试gmail",
      }),
    );

    expect(message).toContain("Subject: =?UTF-8?B?5rWL6K+V?=\r\n");
    expect(message).toContain("Content-Type: text/plain; charset=UTF-8\r\n");
    expect(message.endsWith("\r\n\r\n测试gmail")).toBe(true);
  });

  it("keeps an ASCII subject readable", () => {
    const message = decodeRawMessage(
      encodeGmailMessage({
        from: "sender@example.com",
        subject: "Test message",
        text: "hello",
      }),
    );

    expect(message).toContain("Subject: Test message\r\n");
  });
});

describe("Gmail MIME projection", () => {
  it("reads nested text and preserves attachment metadata", () => {
    const result = projectGmailMessage({
      id: "message-1",
      payload: {
        headers: [{ name: "Subject", value: "Nested" }],
        parts: [
          {
            mimeType: "multipart/alternative",
            parts: [
              {
                mimeType: "text/plain",
                body: { data: Buffer.from("nested body").toString("base64url") },
              },
            ],
          },
          {
            filename: "report.pdf",
            mimeType: "application/pdf",
            body: { attachmentId: "attachment-1", size: 2048 },
          },
        ],
      },
    });

    expect(result).toMatchObject({
      headers: { subject: "Nested" },
      body: "nested body",
      bodyFormat: "text/plain",
      attachments: [
        {
          filename: "report.pdf",
          mimeType: "application/pdf",
          attachmentId: "attachment-1",
          size: 2048,
        },
      ],
    });
  });

  it("falls back to readable text from nested HTML", () => {
    const result = projectGmailMessage({
      payload: {
        parts: [
          {
            mimeType: "multipart/alternative",
            parts: [
              {
                mimeType: "text/html",
                body: {
                  data: Buffer.from("<p>Hello &amp; welcome</p><p>Second line</p>").toString(
                    "base64url",
                  ),
                },
              },
            ],
          },
        ],
      },
    });

    expect(result.body).toBe("Hello & welcome\nSecond line");
    expect(result.bodyFormat).toBe("text/html");
  });
});
