import { productMessage } from "../../shared/product-runtime-name.js";
import type { CliTimeoutContext } from "./error.js";

const CODEX_APP_SERVER_CLIENT_CLOSED_BEFORE_REPLY_RE =
  /\bcodex app-server client closed before turn completed\b/iu;
const CODEX_APP_SERVER_TURN_COMPLETION_IDLE_TIMEOUT_RE =
  /\bcodex app-server turn idle timed out waiting for turn\/completed\b/iu;
const CODEX_SESSION_GENERATION_NOT_CURRENT_RE =
  /\bcodex session generation is no longer current\b/iu;
const CODEX_EXECUTION_NODE_DISCONNECTED_RE =
  /^Codex execution node disconnected; start a fresh attempt\. \((?:execution node (?:failed|disconnected)|execution socket (?:closed|failed))(?:: [^\r\n]{1,240})?\)(?:\r?\n|$)/u;

export function renderCodexAppServerFailureCopy(message: string): string | null {
  const normalizedMessage = message.trim();
  if (CODEX_SESSION_GENERATION_NOT_CURRENT_RE.test(normalizedMessage)) {
    return "⚠️ This Codex session changed before your message could run. Please send it again.";
  }
  if (CODEX_EXECUTION_NODE_DISCONNECTED_RE.test(normalizedMessage)) {
    return "⚠️ Codex execution node disconnected. Start a fresh attempt.";
  }
  if (CODEX_APP_SERVER_CLIENT_CLOSED_BEFORE_REPLY_RE.test(normalizedMessage)) {
    return productMessage(
      "⚠️ Lost the connection to Codex before it confirmed the task was finished. It may still be running. Check the conversation in the OpenClaw app before trying again.",
    );
  }
  if (CODEX_APP_SERVER_TURN_COMPLETION_IDLE_TIMEOUT_RE.test(normalizedMessage)) {
    return productMessage(
      "⚠️ Codex hasn't confirmed whether the task finished. It may still be running. Check the conversation in the OpenClaw app before trying again.",
    );
  }
  return null;
}

const CLI_BACKEND_NO_OUTPUT_STALL_RE =
  /\bCLI produced no output for\s+(\d+)\s*s\s+and was terminated\b/iu;
const CLI_BACKEND_OVERALL_TIMEOUT_RE =
  /\bCLI exceeded timeout\s*\(\s*(\d+)\s*s\s*\)\s+and was terminated\b/iu;

export function renderCliTimeoutReplyCopy(params: {
  message: string;
  cliTimeout?: CliTimeoutContext;
  provider?: string;
  replayPrevented?: boolean;
}): string | null {
  const stall = params.message.match(CLI_BACKEND_NO_OUTPUT_STALL_RE);
  const overall = params.message.match(CLI_BACKEND_OVERALL_TIMEOUT_RE);
  const timeout = params.cliTimeout;
  const seconds = timeout?.timeoutSeconds ?? Number((stall ?? overall)?.[1]);
  if (!Number.isFinite(seconds)) {
    return null;
  }
  const mode = timeout?.mode ?? (stall ? "no-output" : "overall");
  const mayHaveCompletedWork =
    timeout?.observedActivity ||
    timeout?.backgroundTaskCount ||
    timeout?.activeToolCount ||
    params.replayPrevented;
  const workStatus = mayHaveCompletedWork
    ? " Some work may have completed. Check its results before trying again."
    : "";
  const summary = mode === "no-output" ? "The task stopped responding." : "The task took too long.";
  const remedy =
    mode === "no-output"
      ? "Check for a sign-in or confirmation prompt in the terminal."
      : productMessage(
          "Try a smaller task, or increase the task time limit in the OpenClaw app settings.",
        );
  return `⚠️ ${summary}${workStatus} ${remedy}`;
}
