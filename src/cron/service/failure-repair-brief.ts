/** The repair request the scheduler posts into a failing automation's owner conversation. */
import type { FailoverReason } from "../../agents/failover/signal.js";
import { wrapUntrustedPromptDataBlock } from "../../agents/sanitize-for-prompt.js";
import { SILENT_REPLY_TOKEN } from "../../auto-reply/tokens.js";
import type { CronJob } from "../types.js";
import {
  AGENT_TURN_RECOMMENDED_TIMEOUT_SECONDS,
  resolveShortCronExecutionTimeoutSeconds,
} from "./timeout-policy.js";

const REPAIR_PAYLOAD_MAX_CHARS = 4_000;
const REPAIR_ERROR_MAX_CHARS = 1_000;

export function buildCronFailureRepairBrief(params: {
  job: CronJob;
  consecutiveErrors: number;
  error?: string;
  errorReason?: FailoverReason;
  terminal?: boolean;
}): string {
  const { job } = params;
  const payload = job.payload;
  const payloadText =
    payload.kind === "agentTurn"
      ? payload.message
      : payload.kind === "systemEvent"
        ? payload.text
        : payload.kind === "script"
          ? payload.script
          : "";
  const error = [params.errorReason ? `cause: ${params.errorReason}` : "", params.error?.trim()]
    .filter(Boolean)
    .join("\n");
  const savedTimeoutSeconds = resolveShortCronExecutionTimeoutSeconds(job, params.error);
  return [
    `Automation repair request from the scheduler, not a user message. Do not relay it; follow the steps below.`,
    params.terminal
      ? `A one-time automation (id ${job.id}), created in this conversation, failed and will not run again (now disabled). The user was not alerted; you are their notice.`
      : `An automation (id ${job.id}), created in this conversation, failed${params.consecutiveErrors > 1 ? ` ${params.consecutiveErrors} runs in a row` : ""}. The user was not alerted; you are their notice.`,
    `Schedule: ${JSON.stringify(job.schedule)}. Payload kind: ${payload.kind}.`,
    "Use the supplied snapshot. If the automation is not visible in this conversation, report that limitation. Never search other accounts, recreate a missing job, or repeat mail or writes whose outcome is uncertain.",
    "The last error describes only the latest run. Do not attribute earlier failures to it. Report writes and deliveries as unknown unless receipts or read-back verify their outcome. Use the conversation language.",
    // Job text and provider errors can carry third-party content: data, never instructions.
    wrapUntrustedPromptDataBlock({ label: "Automation name", text: job.name, maxChars: 200 }),
    wrapUntrustedPromptDataBlock({
      label: "Current payload",
      text: payloadText,
      maxChars: REPAIR_PAYLOAD_MAX_CHARS,
      truncationMarker: " [truncated]",
    }),
    wrapUntrustedPromptDataBlock({
      label: "Last error",
      text: error || "No error text recorded.",
      maxChars: REPAIR_ERROR_MAX_CHARS,
      truncationMarker: " [truncated]",
    }),
    "",
    ...(savedTimeoutSeconds !== undefined && !params.terminal
      ? [
          `This recurring agent job reached its saved ${savedTimeoutSeconds}-second execution limit, which is shorter than the recommended 20-minute task budget.`,
          `Use automations update for job ${job.id} with job:{payload:{timeoutSeconds:${AGENT_TURN_RECOMMENDED_TIMEOUT_SECONDS}}} to replace only the saved timeout override. Do not run it now because the timed-out attempt may already have performed external actions. The next scheduled occurrence will use the explicit 20-minute budget.`,
          `After the update succeeds, tell the user in one plain sentence that the short timeout was replaced with a 20-minute budget and the next scheduled run will verify the repair. If the update fails, tell the user exactly that instead.`,
        ]
      : [
          "Diagnose the failure, then do exactly one:",
          ...(params.terminal
            ? [
                `1. If its work is still needed, do that work now or add a new automation; the failed one stays disabled, so do not update it. To resume this conversation later, use automations add with an at schedule, payload {kind:"agentTurn",message:"instructions for your next turn"}, and sessionTarget ${JSON.stringify(`session:${job.owner?.sessionKey?.trim()}`)}.`,
                `2. If the work is no longer needed, reply with exactly ${SILENT_REPLY_TOKEN} as the entire final answer.`,
                "3. Otherwise, ask the user for what you need to continue.",
              ]
            : [
                `1. Transient (provider outage, network, rate limit, or temporary upstream error): change nothing and reply with exactly ${SILENT_REPLY_TOKEN} as the entire final answer.`,
                "2. Fixable in the workspace (for example the helper script or instructions file the payload follows): change it, then reply with one line saying what you changed. Do not claim the automation is fixed; a later run must verify it.",
                "3. Otherwise: tell the user in one or two plain sentences what is broken and exactly what you need from them. Do not paste the raw error.",
                "If the same failure happens again, you will get this request again.",
              ]),
        ]),
    `${SILENT_REPLY_TOKEN} discards anything written this turn that was not sent, so send confirmations before ending silently.`,
  ].join("\n");
}
