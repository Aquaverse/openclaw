import { setTimeout as delay } from "node:timers/promises";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { createTransport } from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import { asOptionalRecord } from "openclaw/plugin-sdk/string-coerce-runtime";
import type { ImapAccountConfig } from "./config.js";
import {
  imapRoute,
  canRetryMailConnection,
  mailFailure,
  mailProxy,
  logMailAttempt,
} from "./mail-network.js";

const MAX_READ_BYTES = 1_048_576;

type OutgoingMessage = {
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  text: string;
};

async function openImap(account: ImapAccountConfig, assertCurrent?: () => void, verify = false) {
  let proxy: string | undefined;
  for (let attempt = 0; ; attempt++) {
    if (attempt) {
      assertCurrent?.();
    }
    const start = performance.now();
    const client = new ImapFlow({
      ...imapRoute(proxy, account.secure),
      host: account.host,
      port: account.port,
      secure: account.secure,
      auth: { user: account.user, pass: account.password },
      logger: false,
      maxLiteralSize: MAX_READ_BYTES + 8_192,
      maxResponseSize: MAX_READ_BYTES + 32_768,
    });
    // ImapFlow closes the connection and rejects pending commands on a stream
    // error. Consume the event as well so it cannot terminate the Gateway.
    client.on("error", (error: Error) => {
      logMailAttempt("imap", "session", proxy, start, mailFailure(error));
    });
    try {
      await client.connect();
      logMailAttempt("imap", "connect", proxy, start, "ok");
      return client;
    } catch (error) {
      client.close();
      logMailAttempt("imap", "connect", proxy, start, mailFailure(error));
      if (!canRetryMailConnection(error) || attempt >= 2) {
        throw error;
      }
      // Only verification may make a final direct attempt after a failed tunnel.
      if (attempt === 0) {
        proxy = await mailProxy(account.host, account.port);
        if (proxy) {
          continue;
        }
      }
      if (!verify || (attempt === 1 && !proxy)) {
        throw error;
      }
      proxy = undefined;
      await delay(500);
    }
  }
}

function smtpTransport(account: ImapAccountConfig, proxy?: string) {
  if (!account.smtp) {
    throw new Error("SMTP is not configured for this email account");
  }
  return createTransport({
    ...(proxy ? { proxy } : {}),
    host: account.smtp.host,
    port: account.smtp.port,
    secure: account.smtp.security === "tls",
    requireTLS: account.smtp.security === "starttls",
    auth: { user: account.user, pass: account.password },
  });
}

async function withSmtpConnection<T>(
  account: ImapAccountConfig,
  mode: "verify" | "send",
  operation: (transport: ReturnType<typeof smtpTransport>) => Promise<T>,
  assertCurrent?: () => void,
): Promise<T> {
  let proxy: string | undefined;
  for (let attempt = 0; ; attempt++) {
    if (attempt) {
      assertCurrent?.();
    }
    const start = performance.now();
    const transport = smtpTransport(account, proxy);
    try {
      const result = await operation(transport);
      logMailAttempt("smtp", mode, proxy, start, "ok");
      return result;
    } catch (error) {
      const phase = mailFailure(error);
      logMailAttempt("smtp", mode, proxy, start, phase);
      if (attempt || !account.smtp || !canRetryMailConnection(error, mode === "send")) {
        throw error;
      }
      proxy = await mailProxy(account.smtp.host, account.smtp.port);
      if (!proxy && phase !== "greeting") {
        throw error;
      }
    } finally {
      transport.close();
    }
  }
}

function connectionErrorDetail(error: unknown): string {
  let current: unknown = error;
  const seen = new Set<unknown>();
  const codes = new Set<string>();
  let message = "";
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current);
    const record = asOptionalRecord(current);
    if (!record) {
      message ||= String(current).trim();
      break;
    }
    if (record.authenticationFailed === true) {
      return "Authentication failed";
    }
    // ImapFlow and Nodemailer can wrap the original failure in a generic
    // command error. Keep diagnostic identifiers, never serialize the cause.
    for (const code of [
      record.serverResponseCode,
      record.responseCode,
      record.timeoutType,
      record.originalCode,
      record.code,
    ]) {
      if (
        typeof code === "string" &&
        /^(?:E[A-Z_0-9]+|AUTHENTICATIONFAILED|AUTHORIZATIONFAILED|CONNECT_TIMEOUT|GREETING_TIMEOUT|CERT_HAS_EXPIRED|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|EConnectionClosed)$/.test(
          code,
        )
      ) {
        codes.add(code);
      } else if (code === 535 || code === 534) {
        codes.add(String(code));
      }
    }
    for (const detail of [record.responseText, record.response, record.message]) {
      if (typeof detail === "string" && !/^(?:command failed|NO|BAD)$/i.test(detail.trim())) {
        message ||= detail.trim();
      }
    }
    current = record.cause;
  }
  const details = [...codes].filter((code) => !message.includes(code));
  return [...details, message].filter(Boolean).join(": ") || "Command failed";
}

function mailConnectionError(
  protocol: "IMAP" | "SMTP",
  host: string,
  port: number,
  cause: unknown,
) {
  return new Error(
    `${protocol} connection to ${host}:${port} failed: ${connectionErrorDetail(cause)}`,
    cause instanceof Error ? { cause } : undefined,
  );
}

export async function testEmailConnection(
  account: ImapAccountConfig,
  protocol?: "imap" | "smtp",
  assertCurrent?: () => void,
) {
  if (protocol !== "smtp") {
    let client: ImapFlow | undefined;
    try {
      client = await openImap(account, assertCurrent, true);
      await client.mailboxOpen(account.mailbox, { readOnly: true });
    } catch (cause) {
      throw mailConnectionError("IMAP", account.host, account.port, cause);
    } finally {
      client?.close();
    }
    if (protocol === "imap") {
      return { imap: "ok" as const };
    }
  }
  try {
    await withSmtpConnection(account, "verify", (transport) => transport.verify(), assertCurrent);
  } catch (cause) {
    throw mailConnectionError(
      "SMTP",
      account.smtp?.host ?? "unconfigured",
      account.smtp?.port ?? 0,
      cause,
    );
  }
  return protocol === "smtp"
    ? { smtp: "ok" as const }
    : { imap: "ok" as const, smtp: "ok" as const };
}

export async function listMailboxes(account: ImapAccountConfig) {
  const client = await openImap(account);
  try {
    return (await client.list()).map((mailbox) => {
      const summary: { path: string; specialUse?: string } = { path: mailbox.path };
      if (mailbox.specialUse) {
        summary.specialUse = mailbox.specialUse;
      }
      return summary;
    });
  } finally {
    client.close();
  }
}

async function openReadMailbox(client: ImapFlow, mailbox: string) {
  try {
    await client.mailboxOpen(mailbox, { readOnly: true });
  } catch (cause) {
    const failure = asOptionalRecord(cause);
    const missing = failure?.serverResponseCode === "NONEXISTENT";
    // Some servers return only a generic NO. Check folders only after a failed SELECT.
    const folders =
      !missing && failure?.message === "Command failed"
        ? await client.list().catch(() => undefined)
        : undefined;
    if (missing || (folders && !folders.some((entry) => entry.path === mailbox))) {
      throw new Error(
        `Mailbox ${JSON.stringify(mailbox)} does not exist or is not visible. Use email_mailboxes to check the exact path.`,
        { cause },
      );
    }
    throw new Error(
      `Cannot open mailbox ${JSON.stringify(mailbox)}. Check the path and read permissions.`,
      { cause },
    );
  }
}

export async function searchEmail(
  account: ImapAccountConfig,
  input: {
    mailbox?: string;
    query?: string;
    from?: string;
    to?: string;
    subject?: string;
    unread?: boolean;
    flagged?: boolean;
    since?: string;
    before?: string;
    beforeUid?: number;
    limit: number;
  },
) {
  const client = await openImap(account);
  try {
    const mailbox = input.mailbox ?? account.mailbox;
    await openReadMailbox(client, mailbox);
    const terms: Record<string, unknown> = {};
    if (input.query) {
      terms.or = [
        { subject: input.query },
        { body: input.query },
        { from: input.query },
        { to: input.query },
      ];
    }
    if (input.from) {
      terms.from = input.from;
    }
    if (input.to) {
      terms.to = input.to;
    }
    if (input.subject) {
      terms.subject = input.subject;
    }
    if (input.unread) {
      terms.seen = false;
    }
    if (input.flagged) {
      terms.flagged = true;
    }
    if (input.since) {
      terms.since = input.since;
    }
    if (input.before) {
      terms.before = input.before;
    }
    if (input.beforeUid !== undefined) {
      if (
        !Number.isSafeInteger(input.beforeUid) ||
        input.beforeUid < 2 ||
        input.beforeUid > 4294967295
      ) {
        throw new Error("Invalid email_search beforeUid");
      }
      terms.uid = `1:${input.beforeUid - 1}`;
    }
    if (Object.keys(terms).length === 0) {
      terms.all = true;
    }
    const found = await client.search(terms, { uid: true });
    const matches = Array.isArray(found) ? found : [];
    const uids = matches.slice(-input.limit).toReversed();
    const messages = [];
    for (const uid of uids) {
      const message = await client.fetchOne(
        uid.toString(),
        { uid: true, envelope: true, internalDate: true },
        { uid: true },
      );
      if (!message) {
        continue;
      }
      // The sender's Date may precede delivery by hours. Keep it separate from IMAP INTERNALDATE.
      const received = message.internalDate;
      const receivedAt = typeof received === "string" ? new Date(received) : received;
      messages.push({
        receivedAt:
          receivedAt instanceof Date && Number.isFinite(receivedAt.getTime())
            ? receivedAt.toISOString()
            : null,
        uid: message.uid,
        mailbox,
        subject: message.envelope?.subject ?? "",
        from: message.envelope?.from?.map((entry) => entry.address).filter(Boolean) ?? [],
        to: message.envelope?.to?.map((entry) => entry.address).filter(Boolean) ?? [],
        date:
          message.envelope?.date instanceof Date
            ? message.envelope.date.toISOString()
            : (message.envelope?.date ?? null),
      });
    }
    if (matches.length > uids.length) {
      const last = messages.at(-1);
      if (!last) {
        throw new Error(
          "Search results changed. Retry email_search before reporting an empty mailbox.",
        );
      }
      return [...messages.slice(0, -1), { ...last, nextBeforeUid: uids.at(-1) }];
    }
    return messages;
  } finally {
    client.close();
  }
}

export async function readEmail(account: ImapAccountConfig, uid: number, mailbox?: string) {
  const client = await openImap(account);
  try {
    const selectedMailbox = mailbox ?? account.mailbox;
    await openReadMailbox(client, selectedMailbox);
    const message = await client.fetchOne(
      uid.toString(),
      { uid: true, size: true, source: { maxLength: MAX_READ_BYTES + 1 } },
      { uid: true },
    );
    if (!message || !message.source) {
      throw new Error(`Email UID ${uid} was not found`);
    }
    if ((message.size ?? 0) > MAX_READ_BYTES || message.source.byteLength > MAX_READ_BYTES) {
      throw new Error(`Email UID ${uid} exceeds the 1 MB read limit`);
    }
    const parsed = await simpleParser(message.source);
    return {
      uid,
      mailbox: selectedMailbox,
      messageId: parsed.messageId ?? null,
      subject: parsed.subject ?? "",
      from: parsed.from?.text ?? "",
      to: parsed.to
        ? Array.isArray(parsed.to)
          ? parsed.to.map((value) => value.text)
          : parsed.to.text
        : "",
      cc: parsed.cc
        ? Array.isArray(parsed.cc)
          ? parsed.cc.map((value) => value.text)
          : parsed.cc.text
        : "",
      date: parsed.date?.toISOString() ?? null,
      text: parsed.text?.slice(0, 100_000) ?? "",
    };
  } finally {
    client.close();
  }
}

async function composeMessage(
  account: ImapAccountConfig,
  input: OutgoingMessage,
  keepBcc: boolean,
) {
  const createdAt = new Date();
  const message = new MailComposer({ from: account.from, ...input, date: createdAt }).compile();
  message.keepBcc = keepBcc;
  return { raw: await message.build(), createdAt };
}

export async function saveDraft(account: ImapAccountConfig, input: OutgoingMessage) {
  const { raw, createdAt } = await composeMessage(account, input, true);
  const client = await openImap(account);
  try {
    const mailbox = (await client.list()).find(
      (candidate) => candidate.specialUse === "\\Drafts",
    )?.path;
    if (!mailbox) {
      throw new Error("No IMAP mailbox advertises the \\Drafts special-use flag");
    }
    const appended = await client.append(mailbox, raw, ["\\Draft"], createdAt);
    if (!appended) {
      throw new Error(`IMAP did not confirm the append to ${mailbox}`);
    }
    return {
      status: "saved" as const,
      mailbox,
      ...(typeof appended.uid === "number" ? { uid: appended.uid } : {}),
    };
  } finally {
    client.close();
  }
}

export async function sendEmail(
  account: ImapAccountConfig,
  input: { to: string[]; cc?: string[]; bcc?: string[]; subject: string; text: string },
) {
  const { raw, createdAt: sentAt } = await composeMessage(account, input, false);
  const result = await withSmtpConnection(account, "send", (transport) =>
    transport.sendMail({
      envelope: {
        from: account.from,
        to: [...input.to, ...(input.cc ?? []), ...(input.bcc ?? [])],
      },
      raw,
    }),
  ).catch((error: unknown) => {
    const failure = asOptionalRecord(error);
    if (failure?.code === "EAUTH" || failure?.responseCode === 535) {
      throw new Error(
        "SMTP authentication failed. Check the SMTP username and app password in Email settings before retrying.",
      );
    }
    if (mailFailure(error) === "greeting") {
      throw new Error(
        "SMTP greeting timed out before sending. Check the SMTP server, port and TLS settings.",
      );
    }
    if (
      failure?.code === "EENVELOPE" ||
      (typeof failure?.responseCode === "number" && failure.responseCode >= 400)
    ) {
      throw new Error(
        "SMTP rejected the message. Check the sender, recipient and server policy before retrying.",
      );
    }
    if (
      ["ETIMEDOUT", "ECONNRESET", "EPIPE", "ESOCKET", "ECONNECTION"].includes(
        String(failure?.code),
      ) ||
      failure?.command === "DATA"
    ) {
      throw new Error(
        "SMTP delivery status unknown. Do not resend automatically. Check the server delivery log or confirm with the recipient first.",
      );
    }
    throw error;
  });

  if (!result.accepted?.length) {
    throw new Error(
      result.rejected?.length
        ? "SMTP rejected all recipients. Check recipient addresses before retrying."
        : "SMTP delivery status unknown. Do not resend automatically. Check the server delivery log first.",
    );
  }
  const sent = {
    delivery: result.rejected?.length ? ("partial" as const) : ("sent" as const),
    ...(result.rejected?.length
      ? {
          guidance:
            "SMTP accepted only some recipients. Check rejected addresses and do not resend to accepted recipients.",
        }
      : {}),
    accepted: result.accepted,
    rejected: result.rejected,
    messageId: result.messageId,
  };
  if (!account.saveSentCopy) {
    return { ...sent, sentCopy: { status: "disabled" as const } };
  }

  let client: ImapFlow | undefined;
  try {
    client = await openImap(account);
    const mailbox =
      account.sentMailbox ??
      (await client.list()).find((candidate) => candidate.specialUse === "\\Sent")?.path;
    if (!mailbox) {
      throw new Error("No IMAP mailbox advertises the \\Sent special-use flag");
    }
    const appended = await client.append(mailbox, raw, ["\\Seen"], sentAt);
    if (!appended) {
      throw new Error(`IMAP did not confirm the append to ${mailbox}`);
    }
    return {
      ...sent,
      sentCopy: {
        status: "saved" as const,
        mailbox,
        ...(typeof appended.uid === "number" ? { uid: appended.uid } : {}),
      },
    };
  } catch (error) {
    return {
      ...sent,
      sentCopy: {
        status: "failed" as const,
        error: error instanceof Error ? error.message : String(error),
      },
    };
  } finally {
    client?.close();
  }
}
