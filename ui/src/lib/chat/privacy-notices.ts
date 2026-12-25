import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { parsePrivacyNotice, type PrivacyNotice } from "../../../../src/shared/privacy-notice.ts";

// Private frames precede the final chat event. Never attach them to cached messages.
const notices = new WeakMap<object, Map<string, PrivacyNotice>>();

export function consumePrivacyEvent(client: object, event: { event: string; payload?: unknown }) {
  if (event.event !== "chat.privacy") {
    return false;
  }
  receivePrivacyNotice(client, event.payload);
  return true;
}

function receivePrivacyNotice(client: object, payload: unknown) {
  const { sessionKey, sessionId, runId, notice } = asOptionalRecord(payload) ?? {};
  const parsed = parsePrivacyNotice(notice);
  if (
    !parsed ||
    typeof sessionKey !== "string" ||
    !sessionKey ||
    typeof sessionId !== "string" ||
    !sessionId ||
    typeof runId !== "string" ||
    !runId
  ) {
    return;
  }
  const byRun = notices.get(client) ?? new Map<string, PrivacyNotice>();
  notices.set(client, byRun);
  byRun.set(JSON.stringify([sessionKey, sessionId, runId]), parsed);
  if (byRun.size > 32) {
    const oldest = byRun.keys().next().value;
    if (oldest) {
      byRun.delete(oldest);
    }
  }
}

export function privacyNoticeForRun(
  props: {
    gatewayClient?: object | null;
    selectedSession?: { key: string; sessionId?: string; piiShowReplacements?: boolean };
  },
  runId?: string,
) {
  const { gatewayClient, selectedSession } = props;
  if (
    !gatewayClient ||
    !runId ||
    !selectedSession?.piiShowReplacements ||
    !selectedSession.sessionId
  ) {
    return undefined;
  }
  return notices
    .get(gatewayClient)
    ?.get(JSON.stringify([selectedSession.key, selectedSession.sessionId, runId]));
}
