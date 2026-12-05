import assert from "node:assert/strict";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  outlookGraphJson: vi.fn(async () => ({})),
  credential: {
    accountId: "outlook-account",
    email: "owner@outlook.test",
    accessToken: "synthetic-outlook-access-token",
    refreshToken: "synthetic-outlook-refresh-token",
    expiresAt: Date.now() + 60_000,
    scopes: ["Mail.ReadWrite", "Mail.Send"],
    connectedAt: 1,
    updatedAt: 1,
  },
}));

vi.mock("./oauth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./oauth.js")>()),
  outlookGraphJson: mocks.outlookGraphJson,
  resolveOutlookCredential: vi.fn(async () => mocks.credential),
  selectOutlookCredential: vi.fn(async () => mocks.credential),
}));

import { registerOutlookMailTools } from "./tools.js";

function tool(name: string) {
  const registerTool = vi.fn<OpenClawPluginApi["registerTool"]>();
  registerOutlookMailTools(createTestPluginApi({ id: "outlook-mail", registerTool }));
  const factory = registerTool.mock.calls.find(([, options]) => options?.name === name)?.[0];
  assert(factory && typeof factory !== "function" && "create" in factory, `missing ${name}`);
  const created = factory.create({ assertInvocationCurrent() {} });
  assert(created && !Array.isArray(created), `expected one ${name} tool`);
  return created;
}

it("sends Outlook mail through Microsoft Graph with the selected OAuth account", async () => {
  const result = await tool("outlook_mail_send").execute("send", {
    account: "owner@outlook.test",
    to: ["recipient@example.test"],
    cc: ["reviewer@example.test"],
    subject: "Status update",
    text: "Ready for review.",
  });

  expect(mocks.outlookGraphJson).toHaveBeenCalledWith({
    accessToken: "synthetic-outlook-access-token",
    path: "me/sendMail",
    method: "POST",
    body: {
      message: {
        subject: "Status update",
        body: { contentType: "Text", content: "Ready for review." },
        toRecipients: [{ emailAddress: { address: "recipient@example.test" } }],
        ccRecipients: [{ emailAddress: { address: "reviewer@example.test" } }],
      },
      saveToSentItems: true,
    },
    auditContext: "outlook-mail.send",
  });
  expect(result.details).toEqual({
    ok: true,
    action: "sent",
    account: "owner@outlook.test",
  });
});
