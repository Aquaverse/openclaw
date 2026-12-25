import { isScheduledAcknowledgement } from "../../../cron/scheduled-acknowledgement.js";
import { missingQueries } from "../../../cron/scheduled-query.js";
import { getScheduledCheck } from "../../../infra/agent-run-registry.automation.js";
import { log } from "../logger.js";
import { hasAttemptTerminalState } from "./attempt-terminal-evidence.js";
import type { EmbeddedRunTerminalInput } from "./terminal-resolution-input.js";

// Only continue a proven untouched first dispatch. Never replay a job or a tool batch.
export function continueScheduledTask(
  input: EmbeddedRunTerminalInput,
  interrupted: boolean,
  rawPayloadCount: number,
) {
  const { runParams, attempt, sessionPromptState } = input;
  const check = getScheduledCheck(runParams.runId);
  const missing = missingQueries(check);
  const ack = isScheduledAcknowledgement(
    input.prepared.finalAssistantVisibleText || input.prepared.finalAssistantRawText,
    check?.goal ?? runParams.prompt,
  );
  if (!ack && !missing.length) {
    return false;
  }
  const safe =
    (!check || (check.retry === "available" && check.calls === 0)) &&
    input.firstDispatch &&
    input.prepared.replyDeliveryState === "missing" &&
    input.prepared.sourceReplyDeliveryState === "missing" &&
    input.attemptAssistant?.stopReason === "stop" &&
    !interrupted &&
    !input.pluginHarnessOwnsTransport &&
    !sessionPromptState.activePrompt.internal &&
    !input.replayState.hadPotentialSideEffects &&
    !input.replayState.replayInvalid &&
    attempt.currentAttemptReplayMetadata?.replaySafe === true &&
    attempt.currentAttemptReplayMetadata.hadPotentialSideEffects === false &&
    attempt.toolMetas.length === 0 &&
    !attempt.lastToolError &&
    !attempt.runtimeContinuationStarted &&
    !hasAttemptTerminalState(attempt) &&
    rawPayloadCount <= 1;
  log.warn(
    `[cron-check] runId=${runParams.runId} ack=${ack} missing=${missing.join(",") || "none"} calls=${check?.calls ?? attempt.toolMetas.length} continuation=${safe ? "once" : check?.retry === "restart" ? "restart-skip" : "unsafe-skip"}`,
  );
  if (!safe) {
    return false;
  }
  if (check) {
    check.retry = "continued";
  }
  const goal = check?.goal;
  const reminder =
    goal && goal.length <= 4096 && runParams.prompt.includes(goal)
      ? "\nScheduled request: " + JSON.stringify(goal)
      : "";
  sessionPromptState.activateInternalPrompt(
    "Complete the original scheduled task now. Do not acknowledge instructions. For checks, obtain fresh evidence from the requested sources before reporting success, no_change or NO_REPLY. Respect the original output rules. Check prior progress first. Never repeat completed actions, mail or writes. If blocked, report the blocker." +
      reminder,
  );
  return true;
}
