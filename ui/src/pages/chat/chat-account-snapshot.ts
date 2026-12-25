import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import {
  maskSnapshotText,
  snapshotPolicy,
} from "../../../../extensions/nexus-agent-core/runtime-api.js";
import { showConfirmDialog } from "../../components/confirm-dialog.ts";
import { i18n, t } from "../../i18n/index.ts";
import { readWorkspaceRuleset } from "../../lib/chat/askpepio-preflight.ts";
import { loadCompleteChatHistory } from "../../lib/chat/complete-history.ts";
import { extractTextCached, readTranscriptMediaEntries } from "../../lib/chat/message-extract.ts";
import { isStandaloneToolMessageForDisplay } from "../../lib/chat/message-normalizer.ts";
import { visibleChatHistoryMessages } from "../../lib/chat/message-visibility.ts";

function shareText(message: Record<string, unknown>, names: Set<string>) {
  const media = readTranscriptMediaEntries(message);
  const blocks = Array.isArray(message.content) ? message.content : [];
  const files = Array.isArray(message.attachments) ? message.attachments : [];
  const attachments = blocks
    .map(asOptionalRecord)
    .filter(
      (block) =>
        block &&
        /^(?:input_)?(?:file|attachment|document|audio|image|video|image_url)$/.test(
          String(block.type),
        ),
    );
  for (const raw of [...media, ...attachments, ...files]) {
    const file = asOptionalRecord(raw);
    for (const name of [
      file?.url,
      file?.path,
      file?.downloadUrl,
      file?.fileName,
      file?.filename,
      file?.name,
    ]) {
      if (typeof name === "string" && name.trim() && !name.startsWith("data:")) {
        names.add(name);
      }
    }
  }
  const hasText = !blocks.length || blocks.some((part) => asOptionalRecord(part)?.type === "text");
  const text = hasText ? (extractTextCached(message) ?? "").trim() : "";
  const count = Math.max(media.length, attachments.length, files.length);
  return [text, ...Array<string>(count).fill("[attachment]")].filter(Boolean).join("\n");
}

async function workspaceMatcher(agentId: string | undefined) {
  const matcher = await readWorkspaceRuleset(agentId || "main");
  if (!matcher) {
    throw new Error(t("chat.sessionSharing.snapshotPolicyUnavailable"));
  }
  return matcher;
}

type SnapshotTarget = Parameters<typeof loadCompleteChatHistory>[0];

async function readSnapshotTurns(target: SnapshotTarget) {
  const messages = await loadCompleteChatHistory({
    ...target,
    activeRunError: t("chat.sessionSharing.snapshotRunning"),
  });
  const names = new Set<string>();
  const turns = visibleChatHistoryMessages(messages).flatMap((message) => {
    const entry = asOptionalRecord(message);
    const role = entry?.role;
    if (
      !entry ||
      (role !== "user" && role !== "assistant") ||
      isStandaloneToolMessageForDisplay(message) ||
      (role === "assistant" && (entry?.stopReason === "toolUse" || entry?.isError))
    ) {
      return [];
    }
    const text = shareText(entry, names);
    return text ? [{ role, text }] : [];
  });
  // Remove echoed download URLs before the filenames embedded in them.
  const longestFirst = [...names].toSorted((a, b) => b.length - a.length);
  for (const turn of turns) {
    for (const name of longestFirst) {
      turn.text = turn.text.replaceAll(name, "[attachment]");
    }
    turn.text = maskSnapshotText(turn.text);
  }
  return turns;
}

export async function previewAccountSnapshot(
  target: SnapshotTarget,
  update: boolean,
  version: unknown,
) {
  const policy = snapshotPolicy(version);
  if (!policy) {
    throw new Error(t("chat.sessionSharing.snapshotPolicyUnavailable"));
  }
  const matcher = policy === "managed-v1" ? await workspaceMatcher(target.agentId) : undefined;
  if (!target.isCurrent()) {
    return undefined;
  }
  const turns = await readSnapshotTurns(target);
  if (!target.isCurrent()) {
    return undefined;
  }
  if (matcher && turns.some(({ text }) => matcher(text).length)) {
    throw new Error(t("chat.sessionSharing.snapshotRestricted"));
  }
  if (!turns.some(({ text }) => text.replaceAll("[attachment]", "").trim())) {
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
  if (!confirmed || !target.isCurrent()) {
    return undefined;
  }
  if (policy === "managed-v1") {
    const current = await workspaceMatcher(target.agentId);
    if (turns.some(({ text }) => current(text).length)) {
      throw new Error(t("chat.sessionSharing.snapshotRestricted"));
    }
  }
  // The same session can be edited or switch branches while the dialog is open.
  // Only the exact text that was reviewed can be sent.
  const latest = await readSnapshotTurns(target);
  if (
    turns.length !== latest.length ||
    turns.some((turn, i) => turn.role !== latest[i]?.role || turn.text !== latest[i]?.text)
  ) {
    throw new Error(t("chat.sessionSharing.snapshotChanged"));
  }
  return { turns, chinese, policy };
}
