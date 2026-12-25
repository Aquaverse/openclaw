import {
  isIncognitoSessionKey,
  resolveAgentIdFromSessionKey,
} from "openclaw/plugin-sdk/session-key-runtime";
import { sha256Hex } from "./canonical.js";
import {
  chatSharePrefix,
  type Session,
  shareRequest,
  ShareSignInRequired,
} from "./public-share.js";
import { maskSnapshotText, snapshotPolicy } from "./snapshot-privacy.js";

function renderSnapshot(turns: unknown, chinese: boolean) {
  if (!Array.isArray(turns) || !turns.length) {
    throw new Error("Empty snapshot");
  }
  const messages = turns.map((turn) => {
    if (
      (turn?.role !== "user" && turn?.role !== "assistant") ||
      typeof turn.text !== "string" ||
      !turn.text.trim()
    ) {
      throw new Error("Invalid turn");
    }
    return { role: turn.role, text: maskSnapshotText(turn.text) };
  });
  if (!messages.some(({ text }) => text.replaceAll("[attachment]", "").trim())) {
    throw new Error("Empty snapshot");
  }
  return Buffer.from(
    JSON.stringify({
      type: "conversation",
      version: 1,
      lang: chinese ? "zh" : "en",
      messages,
    }),
  );
}

export class SnapshotPolicyUnavailable extends Error {
  constructor() {
    super("Sharing is blocked. Refresh the sharing policy and try again.");
  }
}

// A reset can reuse a conversation key. Never update the previous instance's public link.
export async function chatSnapshot(session: Session, params: Record<string, unknown>) {
  const { sessionKey, sessionId, action, id } = params;
  if (
    typeof sessionKey !== "string" ||
    !sessionKey.trim() ||
    isIncognitoSessionKey(sessionKey) ||
    typeof sessionId !== "string" ||
    !sessionId.trim()
  ) {
    throw new Error("Invalid session");
  }
  const source = chatSharePrefix(sessionKey) + "snapshot:" + sha256Hex(sessionId);
  const account = sha256Hex(JSON.stringify([session.origin, session.binding, source]));
  if (action !== "status" && params.account !== account) {
    throw new ShareSignInRequired();
  }
  const { items, conversationViewer, snapshotPolicyVersion } = await shareRequest(session, "GET");
  const policy = conversationViewer ? snapshotPolicy(snapshotPolicyVersion) : undefined;
  const item = items.find((entry) => entry.source === source) ?? null;
  if (action === "status") {
    return { account, item, policy };
  }
  if (action === "publish" ? item !== null : !item || item.id !== id) {
    throw new Error("Share changed");
  }
  if (action === "revoke" && item) {
    await shareRequest(session, "DELETE", item.id);
    return { account, item: null, policy };
  }
  if (action !== "publish" && action !== "update") {
    throw new Error("Unknown snapshot action");
  }
  if (!policy || params.policy !== policy) {
    throw new SnapshotPolicyUnavailable();
  }
  const bytes = renderSnapshot(params.turns, params.chinese === true);
  const {
    items: [saved],
  } = await shareRequest(session, item ? "PUT" : "POST", item?.id, {
    source,
    // The source identifies a session, so a racing publisher may have approved different text.
    requireNew: !item,
    name: `Ask-Pepio-${sha256Hex(sessionId).slice(0, 8)}.json`,
    bytes,
    snapshotAgent: resolveAgentIdFromSessionKey(sessionKey),
  });
  return { account, item: saved, policy };
}
