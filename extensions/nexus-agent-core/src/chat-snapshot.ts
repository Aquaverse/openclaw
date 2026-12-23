import { isIncognitoSessionKey } from "openclaw/plugin-sdk/session-key-runtime";
import { sha256Hex } from "./canonical.js";
import {
  chatSharePrefix,
  type Session,
  shareRequest,
  ShareSignInRequired,
} from "./public-share.js";

function renderSnapshot(turns: unknown, chinese: boolean, conversationViewer: boolean) {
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
    return { role: turn.role, text: turn.text };
  });
  if (conversationViewer) {
    return Buffer.from(
      JSON.stringify({
        type: "conversation",
        version: 1,
        lang: chinese ? "zh" : "en",
        messages,
      }),
    );
  }
  // A server without the viewer serves uploaded bytes directly as a sandboxed file.
  const body = messages
    .map((turn) => {
      const text = turn.text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
      const label = turn.role === "user" ? (chinese ? "用户" : "User") : "Ask Pepio";
      return `<article class="${turn.role}"><strong>${label}</strong><div dir="auto">${text}</div></article>`;
    })
    .join("\n");
  const title = chinese ? "只读会话快照" : "Read-only conversation";
  return Buffer.from(`<!doctype html><html lang="${chinese ? "zh" : "en"}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ask Pepio · ${title}</title>
<style>
body{max-width:46rem;margin:auto;padding:2rem 1rem 5rem;font:16px/1.65 system-ui,sans-serif;color:#23262b}
header{border-bottom:1px solid #ddd;padding-bottom:1em;color:#56606d}
article{margin-top:1.5em;padding:1em 1.25em;overflow-wrap:anywhere}
.user{border-radius:1rem;background:#f2f5f7}strong{font-size:.875rem;color:#375462}
article div{white-space:pre-wrap;margin-top:.5rem}
</style><header>Ask Pepio · ${title}</header><main>${body}</main></html>`);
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
  const { items, conversationViewer } = await shareRequest(session, "GET");
  const item = items.find((entry) => entry.source === source) ?? null;
  if (action === "status") {
    return { account, item };
  }
  if (action === "publish" ? item !== null : !item || item.id !== id) {
    throw new Error("Share changed");
  }
  if (action === "revoke" && item) {
    await shareRequest(session, "DELETE", item.id);
    return { account, item: null };
  }
  if (action !== "publish" && action !== "update") {
    throw new Error("Unknown snapshot action");
  }
  const bytes = renderSnapshot(params.turns, params.chinese === true, conversationViewer === true);
  const {
    items: [saved],
  } = await shareRequest(session, item ? "PUT" : "POST", item?.id, {
    source,
    // The source identifies a session, so a racing publisher may have approved different text.
    requireNew: !item,
    name: `Ask-Pepio-${sha256Hex(sessionId).slice(0, 8)}.${conversationViewer ? "json" : "html"}`,
    bytes,
  });
  return { account, item: saved };
}
