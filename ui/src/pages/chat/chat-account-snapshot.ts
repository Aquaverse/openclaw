import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { showConfirmDialog } from "../../components/confirm-dialog.ts";
import { i18n, t } from "../../i18n/index.ts";
import { loadCompleteChatHistory } from "../../lib/chat/complete-history.ts";
import { extractTextCached } from "../../lib/chat/message-extract.ts";
import { isStandaloneToolMessageForDisplay } from "../../lib/chat/message-normalizer.ts";
import { visibleChatHistoryMessages } from "../../lib/chat/message-visibility.ts";

// Best effort only. Always show the exact outgoing text before an upload.
function maskSnapshotText(text: string) {
  return text
    .replace(/\b[\w.+-]{1,128}@[\w.-]+\.[a-z]{2,}\b/giu, "[redacted]")
    .replace(/\b(?:\d{17}[\dx]|1[3-9]\d{9})\b/giu, "[redacted]")
    .replace(
      /\b(?:sk-[\w-]{12,}|Bearer\s+[\w.+/=-]+|(?:password|api[_-]?key|token)\s*[:=]\s*\S+)/giu,
      "[redacted]",
    )
    .replace(/(?:file:\/\/|\/(?:Users|home|private|tmp|var)\/|[A-Z]:\\)[^\s)]+/giu, "[redacted]")
    .replace(/data:(?:image|audio|video)\/[^\s)]+/giu, "[redacted]");
}

export async function previewAccountSnapshot(
  target: Parameters<typeof loadCompleteChatHistory>[0],
  update: boolean,
) {
  const messages = await loadCompleteChatHistory(target);
  if (!target.isCurrent()) {
    return undefined;
  }
  const turns = visibleChatHistoryMessages(messages).flatMap((message) => {
    const entry = asOptionalRecord(message);
    const role = entry?.role;
    if (
      (role !== "user" && role !== "assistant") ||
      isStandaloneToolMessageForDisplay(message) ||
      (role === "assistant" && (entry?.stopReason === "toolUse" || entry?.isError))
    ) {
      return [];
    }
    const text = extractTextCached(message)?.trim();
    return text ? [{ role, text: maskSnapshotText(text) }] : [];
  });
  if (!turns.length) {
    throw new Error(t("chat.sessionSharing.emptySnapshot"));
  }
  if (new TextEncoder().encode(JSON.stringify(turns)).length > 20 * 1024 * 1024) {
    throw new Error(t("chat.sessionSharing.largeSnapshot"));
  }
  const chinese = i18n.getLocale().startsWith("zh");
  const details = turns
    .map(
      ({ role, text }) =>
        (role === "user" ? (chinese ? "用户" : "User") : "Ask Pepio") + "\n" + text,
    )
    .join("\n\n");
  const confirmed = await showConfirmDialog({
    title: t(update ? "chat.sessionSharing.updateSnapshot" : "chat.sessionSharing.publishSnapshot"),
    message: t("chat.sessionSharing.snapshotNotice"),
    details,
    confirmLabel: t(
      update ? "chat.sessionSharing.updateSnapshot" : "chat.sessionSharing.publicConfirmEnable",
    ),
    danger: true,
    canConfirm: target.isCurrent,
  });
  return confirmed ? { turns, chinese } : undefined;
}
