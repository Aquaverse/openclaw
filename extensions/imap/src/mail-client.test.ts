import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ImapAccountConfig } from "./config.js";
import {
  listMailboxes,
  saveDraft,
  searchEmail,
  sendEmail,
  testEmailConnection,
} from "./mail-client.js";

const smtp = vi.hoisted(() => ({
  sendMail: vi.fn(),
  verify: vi.fn(),
  close: vi.fn(),
}));
const createSmtpTransport = vi.hoisted(() => vi.fn(() => smtp));
const imap = vi.hoisted(() => ({
  options: vi.fn(),
  connect: vi.fn(),
  mailboxOpen: vi.fn(),
  search: vi.fn(),
  fetchOne: vi.fn(),
  list: vi.fn(),
  append: vi.fn(),
  close: vi.fn(),
}));

vi.mock("nodemailer", () => ({
  createTransport: createSmtpTransport,
}));

vi.mock("imapflow", () => ({
  ImapFlow: class {
    constructor(options: unknown) {
      imap.options(options);
    }
    on = vi.fn();
    connect = imap.connect;
    mailboxOpen = imap.mailboxOpen;
    search = imap.search;
    fetchOne = imap.fetchOne;
    list = imap.list;
    append = imap.append;
    close = imap.close;
  },
}));

const account = (overrides: Partial<ImapAccountConfig> = {}): ImapAccountConfig => ({
  email: "sender@example.com",
  from: "sender@example.com",
  host: "imap.example.com",
  port: 993,
  secure: true,
  user: "sender",
  password: "fixture-password",
  mailbox: "INBOX",
  saveSentCopy: true,
  watch: { mode: "auto", pollSeconds: 60 },
  allowedSenders: [],
  senderAuth: {
    min: "verified",
    trustedAuthservIds: [],
    acceptTrustedAuthservId: false,
  },
  addressTokens: [],
  smtp: { host: "smtp.example.com", port: 587, security: "starttls" },
  deliver: false,
  includeBody: true,
  maxBytes: 20_000,
  ...overrides,
});

afterEach(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.stubEnv("no_proxy", "*");
  vi.clearAllMocks();
  smtp.sendMail.mockReset().mockResolvedValue({
    accepted: ["recipient@example.com"],
    rejected: [],
    messageId: "<message@example.com>",
  });
  smtp.verify.mockReset().mockResolvedValue(true);
  imap.connect.mockResolvedValue(undefined);
  imap.mailboxOpen.mockResolvedValue(undefined);
  imap.list.mockResolvedValue([{ path: "INBOX" }, { path: "Sent Items", specialUse: "\\Sent" }]);
  imap.append.mockResolvedValue({ uid: 42 });
});

it("reports the IMAP server response instead of a generic command failure", async () => {
  const failure = Object.assign(new Error("Command failed"), {
    responseText: "[AUTHENTICATIONFAILED] Invalid username or password",
  });
  imap.connect.mockRejectedValueOnce(failure);

  await expect(testEmailConnection(account())).rejects.toThrow(
    "IMAP connection to imap.example.com:993 failed: [AUTHENTICATIONFAILED] Invalid username or password",
  );
  expect(smtp.verify).not.toHaveBeenCalled();
});

it("reports SMTP connection details when verification fails", async () => {
  smtp.verify.mockRejectedValueOnce(
    Object.assign(new Error("Connection refused"), { code: "ECONNREFUSED" }),
  );

  await expect(testEmailConnection(account())).rejects.toThrow(
    "SMTP connection to smtp.example.com:587 failed: ECONNREFUSED: Connection refused",
  );
});

it("reconnects once when SMTP closes before its greeting during verification", async () => {
  smtp.verify
    .mockRejectedValueOnce(
      Object.assign(new Error("Greeting never received"), { code: "ETIMEDOUT" }),
    )
    .mockResolvedValueOnce(true);

  await expect(testEmailConnection(account())).resolves.toEqual({ imap: "ok", smtp: "ok" });
  expect(createSmtpTransport).toHaveBeenCalledTimes(2);
  expect(smtp.verify).toHaveBeenCalledTimes(2);
  expect(smtp.close).toHaveBeenCalledTimes(2);
});

it("reconnects once before sending when SMTP closes before its greeting", async () => {
  smtp.sendMail
    .mockRejectedValueOnce(
      Object.assign(new Error("Greeting never received"), { code: "ETIMEDOUT" }),
    )
    .mockResolvedValueOnce({
      accepted: ["recipient@example.com"],
      rejected: [],
      messageId: "<retried@example.com>",
    });

  const result = await sendEmail(account({ saveSentCopy: false }), {
    to: ["recipient@example.com"],
    subject: "Status",
    text: "Ready",
  });

  expect(createSmtpTransport).toHaveBeenCalledTimes(2);
  expect(smtp.sendMail).toHaveBeenCalledTimes(2);
  expect(smtp.close).toHaveBeenCalledTimes(2);
  expect(result).toMatchObject({ delivery: "sent", messageId: "<retried@example.com>" });
});

it("sends one message and archives the same RFC822 bytes in the discovered Sent mailbox", async () => {
  const result = await sendEmail(account(), {
    to: ["recipient@example.com"],
    bcc: ["private@example.com"],
    subject: "Status",
    text: "Ready",
  });

  expect(smtp.sendMail).toHaveBeenCalledOnce();
  const sent = smtp.sendMail.mock.calls[0]?.[0] as {
    envelope: { from: string; to: string[] };
    raw: Buffer;
  };
  expect(sent.envelope).toEqual({
    from: "sender@example.com",
    to: ["recipient@example.com", "private@example.com"],
  });
  expect(sent.raw).toBeInstanceOf(Buffer);
  expect(sent.raw.toString()).not.toContain("Bcc:");
  expect(imap.append).toHaveBeenCalledWith("Sent Items", sent.raw, ["\\Seen"], expect.any(Date));
  expect(result).toMatchObject({
    delivery: "sent",
    messageId: "<message@example.com>",
    sentCopy: { status: "saved", mailbox: "Sent Items", uid: 42 },
  });
});

it("uses the configured Sent mailbox without listing mailboxes", async () => {
  const result = await sendEmail(account({ sentMailbox: "已发送" }), {
    to: ["recipient@example.com"],
    subject: "Status",
    text: "Ready",
  });

  expect(imap.list).not.toHaveBeenCalled();
  expect(imap.append).toHaveBeenCalledWith(
    "已发送",
    expect.any(Buffer),
    ["\\Seen"],
    expect.any(Date),
  );
  expect(result.sentCopy).toMatchObject({ status: "saved", mailbox: "已发送" });
});

it("does not connect to IMAP when Sent-copy archiving is disabled", async () => {
  const result = await sendEmail(account({ saveSentCopy: false }), {
    to: ["recipient@example.com"],
    subject: "Status",
    text: "Ready",
  });

  expect(smtp.sendMail).toHaveBeenCalledOnce();
  expect(imap.connect).not.toHaveBeenCalled();
  expect(result.sentCopy).toEqual({ status: "disabled" });
});

it("does not archive a message that SMTP rejected", async () => {
  smtp.sendMail.mockRejectedValueOnce(new Error("SMTP rejected the message"));

  await expect(
    sendEmail(account(), {
      to: ["recipient@example.com"],
      subject: "Status",
      text: "Ready",
    }),
  ).rejects.toThrow("SMTP rejected the message");
  expect(imap.connect).not.toHaveBeenCalled();
  expect(imap.append).not.toHaveBeenCalled();
});

it("reports SMTP success and a failed Sent copy without resending", async () => {
  imap.append.mockRejectedValueOnce(new Error("append denied"));

  const result = await sendEmail(account(), {
    to: ["recipient@example.com"],
    subject: "Status",
    text: "Ready",
  });

  expect(smtp.sendMail).toHaveBeenCalledOnce();
  expect(result).toMatchObject({
    delivery: "sent",
    accepted: ["recipient@example.com"],
    messageId: "<message@example.com>",
    sentCopy: { status: "failed", error: "append denied" },
  });
});

it("saves a draft in the discovered Drafts mailbox without touching SMTP", async () => {
  imap.list.mockResolvedValueOnce([{ path: "INBOX" }, { path: "Drafts", specialUse: "\\Drafts" }]);

  const result = await saveDraft(account(), {
    to: ["recipient@example.com"],
    bcc: ["private@example.com"],
    subject: "Status",
    text: "Ready",
  });

  expect(smtp.sendMail).not.toHaveBeenCalled();
  expect(imap.append).toHaveBeenCalledWith(
    "Drafts",
    expect.any(Buffer),
    ["\\Draft"],
    expect.any(Date),
  );
  const raw = imap.append.mock.calls[0]?.[1] as Buffer;
  expect(raw.toString()).toContain("To: recipient@example.com");
  expect(raw.toString()).toContain("Bcc: private@example.com");
  expect(result).toMatchObject({ status: "saved", mailbox: "Drafts", uid: 42 });
});

it("lists mailbox paths and special-use roles", async () => {
  imap.list.mockResolvedValueOnce([
    { path: "INBOX", specialUse: "\\Inbox", listed: true },
    { path: "Drafts", specialUse: "\\Drafts", listed: true },
  ]);

  await expect(listMailboxes(account())).resolves.toEqual([
    { path: "INBOX", specialUse: "\\Inbox" },
    { path: "Drafts", specialUse: "\\Drafts" },
  ]);
});

it("searches the selected mailbox with structured server-side filters", async () => {
  imap.search.mockResolvedValueOnce([17]);
  imap.fetchOne.mockResolvedValueOnce({
    uid: 17,
    internalDate: new Date("2026-11-20T11:03:00Z"),
    envelope: {
      subject: "Quarterly report",
      from: [{ address: "sender@example.com" }],
      to: [{ address: "recipient@example.com" }],
      date: new Date("2026-11-20T10:00:00Z"),
    },
  });

  const result = await searchEmail(account(), {
    mailbox: "Archive",
    from: "sender@example.com",
    to: "recipient@example.com",
    subject: "Quarterly report",
    unread: true,
    flagged: true,
    since: "2026-11-01",
    before: "2026-11-21",
    limit: 10,
  });

  expect(imap.mailboxOpen).toHaveBeenCalledWith("Archive", { readOnly: true });
  expect(imap.search).toHaveBeenCalledWith(
    {
      from: "sender@example.com",
      to: "recipient@example.com",
      subject: "Quarterly report",
      seen: false,
      flagged: true,
      since: "2026-11-01",
      before: "2026-11-21",
    },
    { uid: true },
  );
  expect(imap.fetchOne).toHaveBeenCalledWith(
    "17",
    { uid: true, envelope: true, internalDate: true },
    { uid: true },
  );
  expect(result).toEqual([
    expect.objectContaining({
      uid: 17,
      mailbox: "Archive",
      subject: "Quarterly report",
      date: "2026-11-20T10:00:00.000Z",
      receivedAt: "2026-11-20T11:03:00.000Z",
    }),
  ]);
});

it("verifies only the requested stage for interactive connection tests", async () => {
  await expect(testEmailConnection(account(), "imap")).resolves.toEqual({ imap: "ok" });
  expect(smtp.verify).not.toHaveBeenCalled();
  await expect(testEmailConnection(account(), "smtp")).resolves.toEqual({ smtp: "ok" });
  expect(imap.connect).toHaveBeenCalledTimes(1);
  expect(smtp.verify).toHaveBeenCalledTimes(1);
});
it("distinguishes a missing mailbox from an inaccessible mailbox", async () => {
  imap.mailboxOpen.mockRejectedValue(new Error("Command failed"));
  const search = () => searchEmail(account(), { mailbox: "Missing", query: "test", limit: 5 });
  await expect(search()).rejects.toThrow(/mailbox "Missing" does not exist/i);
  imap.list.mockResolvedValueOnce([{ path: "Missing" }]);
  await expect(search()).rejects.toThrow(/cannot open mailbox/i);
  expect(imap.search).not.toHaveBeenCalled();
});
it.each([
  [{ code: "EAUTH", responseCode: 535 }, /authentication failed/i],
  [{ code: "EENVELOPE", responseCode: 550 }, /rejected.*recipient/i],
  [{ code: "ETIMEDOUT", command: "DATA" }, /unknown.*do not resend/i],
] as const)("classifies SMTP failure without resending %j", async (failure, expected) => {
  smtp.sendMail.mockRejectedValueOnce(Object.assign(new Error("private diagnostics"), failure));
  await expect(
    sendEmail(account(), { to: ["recipient@example.com"], subject: "Status", text: "Ready" }),
  ).rejects.toThrow(expected);
  expect(smtp.sendMail).toHaveBeenCalledOnce();
  expect(imap.append).not.toHaveBeenCalled();
});

it("distinguishes partial SMTP acceptance from complete submission", async () => {
  smtp.sendMail.mockResolvedValueOnce({
    accepted: ["first@example.test"],
    rejected: ["second@example.test"],
    messageId: "<partial@example.test>",
  });
  const result = await sendEmail(account(), {
    to: ["first@example.test", "second@example.test"],
    subject: "Fixture",
    text: "Test",
  });
  expect(result).toMatchObject({
    delivery: "partial",
    sentCopy: { status: "saved" },
    rejected: ["second@example.test"],
  });
  expect(smtp.sendMail).toHaveBeenCalledOnce();
});
it.each([
  [{ code: "EAUTH", responseCode: 535 }, "authentication failed"],
  [{ code: "EENVELOPE", responseCode: 550 }, "SMTP rejected"],
  [{ command: "DATA", code: "ETIMEDOUT" }, "Do not resend automatically"],
  [{ command: "DATA", code: "ECONNRESET" }, "Do not resend automatically"],
] as const)("does not retry or save a sent copy after %j", async (failure, hint) => {
  smtp.sendMail.mockRejectedValueOnce(Object.assign(new Error("fixture"), failure));
  await expect(
    sendEmail(account(), { to: ["first@example.test"], subject: "Fixture", text: "Test" }),
  ).rejects.toThrow(hint);
  expect(smtp.sendMail).toHaveBeenCalledOnce();
  expect(imap.append).not.toHaveBeenCalled();
});

it.each([
  [{ accepted: [], rejected: ["blocked@example.test"] }, "SMTP rejected"],
  [{}, "Do not resend automatically"],
] as const)("does not mark empty SMTP acceptance as sent: %j", async (response, hint) => {
  smtp.sendMail.mockResolvedValueOnce(response);
  await expect(
    sendEmail(account(), { to: ["blocked@example.test"], subject: "Test", text: "Test" }),
  ).rejects.toThrow(hint);
  expect(smtp.sendMail).toHaveBeenCalledOnce();
  expect(imap.append).not.toHaveBeenCalled();
});

it("continues past the newest page without repeating UIDs when newer mail arrives", async () => {
  imap.search.mockResolvedValueOnce([2, 8, 11]).mockResolvedValueOnce([2]);
  for (const uid of [11, 8, 2]) {
    imap.fetchOne.mockResolvedValueOnce({ uid });
  }
  const first = await searchEmail(account(), { limit: 2 });
  expect(first.map((m) => m.uid)).toEqual([11, 8]);
  expect(first.at(-1)).toMatchObject({ nextBeforeUid: 8, receivedAt: null });
  const second = await searchEmail(account(), { limit: 2, beforeUid: 8 });
  expect(imap.search).toHaveBeenLastCalledWith({ uid: "1:7" }, { uid: true });
  expect(second.map((m) => m.uid)).toEqual([2]);
  expect(second.at(-1)).not.toHaveProperty("nextBeforeUid");
});

function configureProxy() {
  vi.stubEnv("no_proxy", "localhost");
  vi.stubEnv("https_proxy", "http://127.0.0.1:7890");
  vi.stubEnv("OPENCLAW_PROXY_ACTIVE", "0");
}

it("retries a stalled greeting through CONNECT with STARTTLS still required", async () => {
  configureProxy();
  smtp.verify.mockRejectedValueOnce(
    Object.assign(new Error("Greeting never received"), { code: "ETIMEDOUT" }),
  );
  await testEmailConnection(account(), "smtp");
  expect(createSmtpTransport).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ proxy: "http://127.0.0.1:7890", requireTLS: true }),
  );
});

it("uses the proxy only for opening IMAP and never retries a failed append", async () => {
  configureProxy();
  imap.connect.mockRejectedValueOnce(Object.assign(new Error("reset"), { code: "ECONNRESET" }));
  imap.append.mockRejectedValueOnce(Object.assign(new Error("reset"), { code: "ECONNRESET" }));
  const result = await sendEmail(account(), {
    to: ["a@example.test"],
    subject: "Test",
    text: "test",
  });
  expect(imap.options).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ proxy: "http://127.0.0.1:7890", secure: true }),
  );
  expect(result.sentCopy.status).toBe("failed");
  expect(imap.append).toHaveBeenCalledOnce();
  expect(smtp.sendMail).toHaveBeenCalledOnce();
});

it("does not replay an ambiguous SMTP reset even with a configured proxy", async () => {
  configureProxy();
  smtp.sendMail.mockRejectedValueOnce(
    Object.assign(new Error("reset"), { code: "ECONNRESET", command: "CONN" }),
  );
  await expect(
    sendEmail(account(), { to: ["a@example.test"], subject: "Test", text: "test" }),
  ).rejects.toThrow();
  expect(smtp.sendMail).toHaveBeenCalledOnce();
});

it("honors port-specific NO_PROXY when SMTP connection fails", async () => {
  configureProxy();
  vi.stubEnv("no_proxy", "smtp.example.com:587");
  smtp.verify.mockRejectedValueOnce(Object.assign(new Error("reset"), { code: "ECONNRESET" }));
  await expect(testEmailConnection(account(), "smtp")).rejects.toThrow();
  expect(smtp.verify).toHaveBeenCalledOnce();
});

it("stops a pending connection check when the requesting account changes", async () => {
  configureProxy();
  smtp.verify.mockRejectedValueOnce(
    Object.assign(new Error("Greeting never received"), { code: "ETIMEDOUT" }),
  );
  await expect(
    testEmailConnection(account(), "smtp", () => {
      throw new Error("account changed");
    }),
  ).rejects.toThrow("account changed");
  expect(smtp.verify).toHaveBeenCalledOnce();
});

it.each(["EAUTH", "ETLS"])("does not reattempt %s through a proxy", async (code) => {
  configureProxy();
  smtp.verify.mockRejectedValueOnce(Object.assign(new Error("Rejected"), { code }));
  await expect(testEmailConnection(account(), "smtp")).rejects.toThrow();
  expect(smtp.verify).toHaveBeenCalledOnce();
});

it.each([undefined, "ProxyConnectionError"])(
  "recovers verification after a direct reset and failed proxy tunnel (%s)",
  async (originalCode) => {
    configureProxy();
    imap.connect
      .mockRejectedValueOnce(Object.assign(new Error("reset"), { code: "ECONNRESET" }))
      .mockRejectedValueOnce(Object.assign(new Error("tunnel"), { code: "EPROXY", originalCode }));
    const current = vi.fn();
    await expect(testEmailConnection(account(), "imap", current)).resolves.toEqual({ imap: "ok" });
    expect(imap.connect).toHaveBeenCalledTimes(3);
    expect(current).toHaveBeenCalledTimes(2);
    expect(smtp.verify).not.toHaveBeenCalled();
  },
);

it("retains an IMAP authentication classification even with a generic server NO", async () => {
  imap.connect.mockRejectedValueOnce(
    Object.assign(new Error("Command failed"), { authenticationFailed: true, responseText: "NO" }),
  );
  await expect(testEmailConnection(account())).rejects.toThrow(/authentication failed/i);
  expect(imap.connect).toHaveBeenCalledTimes(1);
  expect(smtp.verify).not.toHaveBeenCalled();
});

it.each([
  [{ serverResponseCode: "AUTHENTICATIONFAILED", responseText: "NO" }, "AUTHENTICATIONFAILED"],
  [{ cause: { originalCode: "ETIMEDOUT" } }, "ETIMEDOUT"],
])("keeps structured IMAP failure codes for the setup screen", async (details, code) => {
  imap.connect.mockRejectedValue(Object.assign(new Error("Command failed"), details));
  await expect(testEmailConnection(account())).rejects.toThrow(code);
  expect(smtp.verify).not.toHaveBeenCalled();
});
