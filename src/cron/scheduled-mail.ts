import { createHash } from "node:crypto";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { missingQueries, type ScheduledCheck } from "./scheduled-query.js";

type Receipt = "accepted" | "partial" | "unknown";
// The invocation owns retries. Never share a receipt across jobs, accounts or occurrences.
const receipts = new WeakMap<ScheduledCheck, Map<string, Receipt>>();

export async function runScheduledMail<T extends { details?: unknown }>(
  check: ScheduledCheck,
  args: unknown,
  send: () => Promise<T>,
): Promise<T> {
  const missing = missingQueries(check);
  if (check.unverifiedSheetWrite && !missing.includes("sheets")) {
    missing.push("sheets");
  }
  if (missing.length && /日报|周报|月报|报表|报告|\breport[s]?\b/iu.test(check.goal)) {
    throw new Error(
      "Scheduled report incomplete (" +
        missing.join(", ") +
        "). Complete the missing checks before sending.",
    );
  }
  const fields = isRecord(args) ? args : {};
  // Switching sender aliases after a lost response must not resend the same report.
  const addresses = (value: unknown) =>
    Array.isArray(value) ? [...new Set(value.map((item) => String(item).trim()))].toSorted() : [];
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        addresses(fields.to),
        addresses(fields.cc),
        addresses(fields.bcc),
        fields.subject,
        fields.text,
      ]),
    )
    .digest("hex");
  const attempts = receipts.get(check) ?? new Map<string, Receipt>();
  if (attempts.has(fingerprint)) {
    throw new Error("Do not repeat this scheduled email. Check the SMTP receipt before retrying.");
  }
  receipts.set(check, attempts);
  // Mark before awaiting SMTP. A lost response cannot prove that the server rejected the mail.
  attempts.set(fingerprint, "unknown");
  check.replayUnsafe = true;
  let result: T;
  try {
    result = await send();
  } catch (error) {
    // IMAP account selection fails before opening SMTP. Allow a corrected account.
    if (
      error instanceof Error &&
      /^(?:Multiple configured email accounts match |No configured email account matches |No configured email accounts are available$)/u.test(
        error.message,
      )
    ) {
      attempts.delete(fingerprint);
    }
    throw error;
  }
  const details = result.details;
  if (isRecord(details) && Array.isArray(details.accepted) && details.accepted.length) {
    if (
      details.delivery === "partial" ||
      (Array.isArray(details.rejected) && details.rejected.length)
    ) {
      attempts.set(fingerprint, "partial");
    } else if (details.delivery === "sent") {
      attempts.set(fingerprint, "accepted");
    }
  }
  return result;
}

export function scheduledMailStatus(check?: ScheduledCheck) {
  if (!check) {
    return;
  }
  const attempts = receipts.get(check);
  const zh = /\p{Script=Han}/u.test(check.goal);
  if (!attempts?.size) {
    return;
  }
  const outcomes = new Set(attempts.values());
  if (outcomes.has("unknown")) {
    return {
      failed: true,
      text: zh
        ? "邮件发送结果未知，请先核对邮件服务器记录，勿重复发送。"
        : "Email status unknown. Check SMTP logs before resending.",
    };
  }
  if (outcomes.has("partial")) {
    return {
      failed: true,
      text: zh
        ? "邮件服务器只接受了部分收件人，请勿整批重发。"
        : "SMTP accepted only some recipients. Do not resend the entire batch.",
    };
  }
  return {
    failed: false,
    text: zh ? "邮件服务器已接受邮件，请勿重复发送。" : "SMTP accepted the email. Do not resend.",
  };
}
