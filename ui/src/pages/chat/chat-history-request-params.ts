import { webKitHostWindow } from "../../app/native-webkit-bridge.ts";
import { isLoopbackHostname } from "../../lib/gateway-locality.ts";
import type { ChatHistoryState } from "./chat-transcript-metadata.ts";

export const CHAT_HISTORY_REQUEST_LIMIT = 80;
const CHAT_HISTORY_REQUEST_MAX_BYTES = 256 * 1024;
export const CHAT_HISTORY_TOOL_RESULT_MAX_CHARS = 2_000;

export function chatHistoryRequestParams(
  method: "chat.history" | "chat.startup",
  sessionKey: string,
  requestAgentId: string | undefined,
  cursor?: string,
  inputRunIds: string[] = [],
  historyState?: ChatHistoryState,
) {
  // Fetch older messages through the existing older cursor. Delta and run
  // reconciliation must retain their full window across reconnects.
  const desktopTail =
    method === "chat.startup" &&
    cursor === undefined &&
    !inputRunIds.length &&
    webKitHostWindow()?.webkit?.messageHandlers?.openclawCommands &&
    isLoopbackHostname(window.location.hostname);
  const knownState =
    cursor !== undefined && historyState
      ? {
          ...(historyState.pendingInputs
            ? { pendingInputs: historyState.stateRevision.pendingInputs }
            : {}),
          ...(historyState.sessionInfo
            ? { sessionInfo: historyState.stateRevision.sessionInfo }
            : {}),
          ...(method === "chat.startup" && historyState.commands
            ? { commands: historyState.stateRevision.commands }
            : {}),
        }
      : {};
  return {
    sessionKey,
    toolResultMaxChars: CHAT_HISTORY_TOOL_RESULT_MAX_CHARS,
    knownState,
    ...(requestAgentId ? { agentId: requestAgentId } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
    limit: desktopTail ? 40 : CHAT_HISTORY_REQUEST_LIMIT,
    maxBytes: desktopTail ? 128 * 1024 : CHAT_HISTORY_REQUEST_MAX_BYTES,
    ...(inputRunIds.length ? { inputRunIds } : {}),
  };
}
