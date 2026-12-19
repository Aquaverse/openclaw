import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  downloadGmailAttachment: vi.fn(),
  gmailDecision: "allow" as "allow" | "ask" | "deny",
  resolveGmailCredential: vi.fn(async () => ({
    accountId: "gmail-account",
    email: "owner@example.test",
    accessToken: "synthetic-gmail-access-token",
    scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
  })),
  selectGmailCredential: vi.fn(async () => ({
    accountId: "gmail-account",
    email: "owner@example.test",
    accessToken: "synthetic-gmail-access-token",
    scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
  })),
  gmailApiJson: vi.fn(async () => ({ id: "draft-1" })),
}));

vi.mock("./oauth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./oauth.js")>()),
  resolveGmailCredential: mocks.resolveGmailCredential,
  selectGmailCredential: mocks.selectGmailCredential,
  gmailApiJson: mocks.gmailApiJson,
}));

vi.mock("./policy.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./policy.js")>()),
  getGmailActionPolicies: vi.fn(async () => ({ read: mocks.gmailDecision })),
}));

// mock-isolation: The managed-media transfer owner has its own production-path contract tests.
vi.mock("./google-file-transfer.js", () => ({
  downloadGmailAttachment: mocks.downloadGmailAttachment,
}));

import { projectGmailMessage } from "./gmail-message.js";
import { encodeGmailMessage, registerGmailTools } from "./tools.js";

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

it("downloads Gmail attachment content into managed conversation media", async () => {
  mocks.downloadGmailAttachment.mockResolvedValueOnce({
    content: [{ type: "text", text: "Downloaded report.pdf" }],
    details: { mediaId: "managed-report.pdf" },
  });
  const registerTool = vi.fn<OpenClawPluginApi["registerTool"]>();
  registerGmailTools(createTestPluginApi({ id: "google-workspace", registerTool }));
  const factory = registerTool.mock.calls.find(
    ([, options]) => options?.name === "gmail_attachment_download",
  )?.[0];
  assert(factory && typeof factory !== "function" && "create" in factory);
  const tool = factory.create({ assertInvocationCurrent() {} });
  assert(tool && !Array.isArray(tool));

  const result = await tool.execute("download", {
    account: "owner@example.test",
    messageId: "message-1",
    attachmentId: "attachment-1",
    filename: "report.pdf",
    mimeType: "application/pdf",
  });

  expect(result.details).toEqual({ mediaId: "managed-report.pdf" });
  expect(mocks.downloadGmailAttachment).toHaveBeenCalledWith(
    expect.objectContaining({
      accessToken: "synthetic-gmail-access-token",
      messageId: "message-1",
      attachmentId: "attachment-1",
      filename: "report.pdf",
      mimeType: "application/pdf",
    }),
  );
});

it("applies the Gmail read policy to attachment downloads", async () => {
  const on = vi.fn<OpenClawPluginApi["on"]>();
  registerGmailTools(createTestPluginApi({ id: "google-workspace", on }));
  const beforeToolCall = on.mock.calls.find(([name]) => name === "before_tool_call")?.[1];
  assert(beforeToolCall);
  const event = {
    toolName: "gmail_attachment_download",
    params: { account: "owner@example.test", messageId: "message-1" },
  };

  mocks.gmailDecision = "ask";
  await expect(beforeToolCall(event, undefined)).resolves.toMatchObject({
    requireApproval: { title: "Read Gmail message" },
  });
  await expect(
    beforeToolCall(event, { toolName: "gmail_attachment_download", trigger: "cron" }),
  ).resolves.toBeUndefined();

  mocks.gmailDecision = "deny";
  await expect(beforeToolCall(event, undefined)).resolves.toMatchObject({ block: true });
});

it("updates an existing Gmail draft by id instead of creating a duplicate", async () => {
  mocks.resolveGmailCredential.mockResolvedValueOnce({
    accountId: "gmail-account",
    email: "owner@example.test",
    accessToken: "synthetic-gmail-access-token",
    scopes: [
      "https://www.googleapis.com/auth/gmail.send",
      "https://www.googleapis.com/auth/gmail.compose",
    ],
  });
  const registerTool = vi.fn<OpenClawPluginApi["registerTool"]>();
  registerGmailTools(createTestPluginApi({ id: "google-workspace", registerTool }));
  const factory = registerTool.mock.calls.find(
    ([, options]) => options?.name === "gmail_draft",
  )?.[0];
  assert(factory && typeof factory !== "function" && "create" in factory);
  const tool = factory.create({ assertInvocationCurrent() {} });
  assert(tool && !Array.isArray(tool));

  await tool.execute("draft", {
    account: "owner@example.test",
    draftId: "draft-1",
    subject: "Updated",
    text: "new body",
  });

  expect(mocks.gmailApiJson).toHaveBeenCalledWith(
    expect.objectContaining({
      path: "users/me/drafts/draft-1",
      method: "PUT",
      body: { message: { raw: expect.any(String) } },
    }),
  );
});
