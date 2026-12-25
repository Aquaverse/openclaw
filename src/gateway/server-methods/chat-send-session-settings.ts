import { withPrivacyNoticeRecipient } from "../../askpepio/privacy-notice.js";
import {
  normalizeSessionToolOverrides,
  sessionToolOverridesEqual,
} from "../../config/sessions/session-tool-overrides.js";
import type { SessionEntry } from "../../config/sessions/types.js";
import { getRpcSourceIdentity } from "../../sessions/session-controller.rpc-sources.js";
import type { StartChatDispatchParams } from "./chat-send-agent-dispatch.types.js";
import type { NormalizedChatSendRequest } from "./chat-send-request.js";

export const SESSION_SETTINGS_CHANGED_ERROR_REASON = "session-settings-changed";
type AdmittedChatSendSessionSettings =
  | Readonly<
      Pick<SessionEntry, "permissionMode" | "toolOverrides" | "piiReplace" | "piiShowReplacements">
    >
  | undefined;

export function captureAdmittedChatSendSessionSettings(params: {
  commit: boolean;
  entry: SessionEntry | undefined;
  expectedPermissionMode: NormalizedChatSendRequest["p"]["expectedPermissionMode"];
  expectedToolOverrides: NormalizedChatSendRequest["p"]["expectedToolOverrides"];
}): AdmittedChatSendSessionSettings {
  const { entry, expectedPermissionMode, expectedToolOverrides } = params;
  if (
    (expectedPermissionMode !== undefined &&
      (entry?.permissionMode ?? null) !== expectedPermissionMode) ||
    (expectedToolOverrides !== undefined &&
      !sessionToolOverridesEqual(entry?.toolOverrides, expectedToolOverrides))
  ) {
    throw new Error(SESSION_SETTINGS_CHANGED_ERROR_REASON);
  }
  if (!params.commit) {
    return undefined;
  }
  return Object.freeze({
    permissionMode: entry?.permissionMode,
    toolOverrides: normalizeSessionToolOverrides(entry?.toolOverrides),
    piiReplace: entry?.piiReplace,
    piiShowReplacements: entry?.piiShowReplacements,
  });
}

/** Private replacements must never enter chat broadcasts, replay buffers, or the transcript. */
export function dispatchWithPrivacyNotice<T>(
  { admission, client, context, session }: StartChatDispatchParams,
  isRunCurrent: () => boolean,
  dispatch: () => T,
): T {
  const connId = client?.connId;
  if (!connId || admission.admittedSessionSettings?.piiShowReplacements !== true) {
    return dispatch();
  }
  const { sessionKey, agentId, clientRunId: runId } = session;
  return withPrivacyNoticeRecipient(
    {
      runId,
      sessionKey,
      send(notice) {
        if (isRunCurrent() && !client.invalidated && !client.connectionSignal?.aborted) {
          const sessionId = getRpcSourceIdentity(admission.activeRunAbort.entry).sessionId;
          context.broadcastToConnIds(
            "chat.privacy",
            { sessionKey, sessionId, agentId, runId, notice },
            new Set([connId]),
          );
        }
      },
    },
    dispatch,
  );
}
