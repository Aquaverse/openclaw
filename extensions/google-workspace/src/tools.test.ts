import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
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
