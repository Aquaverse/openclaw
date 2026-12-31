import { describe, expect, it, vi } from "vitest";
import { captureAgentTerminalSnapshot } from "../../agents/embedded-agent-runner/run/attempt-terminal-snapshot.js";
import { buildTraceToolSummary } from "../../agents/embedded-agent-runner/run/run-attempt-result.js";
import { resolveEmbeddedRunTerminal } from "../../agents/embedded-agent-runner/run/terminal-resolution.js";
import {
  makeTerminalInput,
  emptyAssistant,
  expectComplete,
} from "../../agents/embedded-agent-runner/run/terminal-resolution.test-support.js";
import { createToolTerminalObserver } from "../../agents/tool-terminal-outcome.js";
import { toPluginCronChangedEvent } from "../../gateway/server-cron-plugin-job.js";
import { onAgentEvent } from "../../infra/agent-events.js";
import { getAgentRunContext } from "../../infra/agent-run-registry.js";
import { expectObjectFields } from "../../test-utils/mock-call-assertions.js";
import { resolveAdmittedCronCompletionStatus } from "../completion-status.js";
import { runScheduledMail } from "../scheduled-mail.js";
import { makeIsolatedAgentJobFixture, makeIsolatedAgentParamsFixture } from "./job-fixtures.js";
import { setupRunCronIsolatedAgentTurnSuite } from "./run.suite-helpers.js";
import * as harness from "./run.test-harness.js";

const runCronIsolatedAgentTurn = await harness.loadRunCronIsolatedAgentTurn();
const runTurn = ({
  job,
  ...overrides
}: { job?: Record<string, unknown>; [key: string]: unknown } = {}) =>
  runCronIsolatedAgentTurn(
    makeIsolatedAgentParamsFixture({ ...overrides, job: makeIsolatedAgentJobFixture(job) }),
  );
function mockAgentRun(result: Record<string, unknown> = {}) {
  harness.runWithModelFallbackMock.mockResolvedValueOnce({
    result: { result: { payloads: [], meta: {}, ...result } },
    provider: "anthropic",
    model: "claude-opus-4-8",
    attempts: [],
  });
}
function mockChildRun(payloads: unknown[] = [], collector = true, meta = {}) {
  mockAgentRun({
    payloads,
    meta,
    acceptedSessionSpawns: [
      { runId: "run-child", childSessionKey: "agent:default:child", collector },
    ],
  });
}
const failedDeliveryState = (error: string) => ({
  status: "not-delivered",
  delivered: false,
  error,
  failureNotification: { status: "not-requested" },
});
function mockDelivery(overrides: Record<string, unknown>) {
  harness.dispatchCronDeliveryMock.mockResolvedValueOnce({
    delivered: false,
    deliveryAttempted: true,
    deliveryPayloads: [],
    ...overrides,
  });
}
async function useRealOutcome() {
  const { resolveCronPayloadOutcome } =
    await vi.importActual<typeof import("./helpers.js")>("./helpers.js");
  harness.resolveCronPayloadOutcomeMock.mockImplementation(resolveCronPayloadOutcome);
}

describe("runCronIsolatedAgentTurn - meta.error status propagation", () => {
  setupRunCronIsolatedAgentTurnSuite();
  it.each([false, true])(
    "maps rejected record_result to the final run outcome (recovered=%s)",
    async (recovered) => {
      await useRealOutcome();
      const observe = createToolTerminalObserver("synthetic-record");
      const toolName = "automations";
      const failure = observe({
        toolName,
        outcome: "failure",
        executionStarted: false,
        arguments: { action: "record_result", outcome: "changed" },
        failure: { error: "private validation details" },
      });
      const terminal = recovered
        ? observe({
            toolName,
            outcome: "success",
            arguments: { action: "record_result", outcome: "done" },
          })
        : failure;
      const toolSummary = buildTraceToolSummary({
        toolMetas: [
          { toolName, isError: true },
          ...(recovered ? [{ toolName, isError: false }] : []),
        ],
        lastToolError: terminal.lastToolError,
      });
      mockAgentRun({ payloads: [{ text: "Report prepared" }], meta: { toolSummary } });
      mockDelivery({});
      const result = await runTurn();
      expect(result.status).toBe(recovered ? "ok" : "error");
      expect(resolveAdmittedCronCompletionStatus({}, result.status, "not-requested")).toBe(
        recovered ? "succeeded" : "failed",
      );
      if (!recovered) {
        expect(result.error).toContain("record_result");
        expect(result.error).not.toContain("private");
      }
    },
  );

  it.each([false, true])(
    "carries native-selected observations to the hook unless delivery replaces the failure (%s)",
    async (deliveryReplacesFailure) => {
      await useRealOutcome();
      const assistant = emptyAssistant({
        stopReason: "error",
        errorMessage: "synthetic selected failure",
      });
      const agentTerminal = captureAgentTerminalSnapshot({
        terminalMessage: assistant,
        reachedPromptBoundary: true,
        success: false,
        hasHookError: true,
      });
      const native = await resolveEmbeddedRunTerminal(
        makeTerminalInput({
          assistant,
          attemptOverrides: {
            agentTerminal,
            terminal: {
              kind: "failed",
              source: "prompt",
              error: new Error("synthetic selected failure"),
            },
            replayMetadata: { hadPotentialSideEffects: true, replaySafe: false },
          },
        }),
      );
      expectComplete(native);
      expect(native.result.payloads).toHaveLength(1);
      expect(native.result.payloads?.[0]?.isError).toBe(true);
      const selectedErrorText = native.result.payloads?.[0]?.text;
      expect(selectedErrorText).toBeTruthy();
      expect(selectedErrorText).not.toBe(assistant.errorMessage);
      mockAgentRun(native.result);
      mockDelivery(
        deliveryReplacesFailure
          ? { disposition: { kind: "error", error: "different selected delivery failure" } }
          : { disposition: { kind: "pending" } },
      );
      const result = await runTurn();
      const hook = toPluginCronChangedEvent(
        {
          ...result,
          action: "finished",
          jobId: "synthetic-job",
          runId: "synthetic-run",
          runAtMs: 1,
        },
        undefined,
      );
      expect(result.status).toBe("error");
      expect(result.agentTerminal).toBe(deliveryReplacesFailure ? undefined : agentTerminal);
      expect(hook.agentTerminal).toBe(deliveryReplacesFailure ? undefined : agentTerminal);
      expect(hook.error).toBe(
        deliveryReplacesFailure ? "different selected delivery failure" : selectedErrorText,
      );
    },
  );

  it.each([false, true])(
    "keeps delivery target failure separate from execution (agent failed: %s)",
    async (agentFailed) => {
      await useRealOutcome();
      const reply = agentFailed ? "Task blocked" : "REPORT_COMPLETE";
      mockAgentRun({
        payloads: [{ text: reply, ...(agentFailed ? { isError: true } : {}) }],
        meta: { finalAssistantVisibleText: reply },
      });
      const deliveryError = "Channel is required (no configured channels detected).";
      mockDelivery({
        disposition: { kind: "error", errorKind: "delivery-target", error: deliveryError },
        deliveryAttempted: false,
        deliveryError,
        deliveryState: failedDeliveryState(deliveryError),
        summary: reply,
        outputText: reply,
        deliveryPayloads: [{ text: reply }],
      });
      const result = await runTurn();
      expectObjectFields(result, {
        status: agentFailed ? "error" : "ok",
        error: agentFailed ? "Task blocked" : undefined,
        delivered: false,
        deliveryError,
        ...(!agentFailed ? { summary: reply, outputText: reply } : {}),
      });
    },
  );

  it("fails a claimed completion when SMTP accepted only part of the batch", async () => {
    await useRealOutcome();
    harness.mockRunCronFallbackPassthrough();
    harness.runEmbeddedAgentMock.mockImplementationOnce(async (params) => {
      const invocation = getAgentRunContext(params.runId)?.cronRunsByJobId?.get("test-job");
      if (!invocation?.scheduledCheck) {
        throw new Error("missing scheduled invocation");
      }
      await runScheduledMail(invocation.scheduledCheck, {}, async () => ({
        details: { delivery: "partial", accepted: ["a@example.org"], rejected: ["b@example.org"] },
      }));
      invocation.result = { outcome: "done", summary: "Everyone notified" };
      return { payloads: [{ text: "Everyone notified" }], meta: {} };
    });
    const run = await runTurn();
    expect(run.status).toBe("error");
    expect(run.error).toContain("SMTP accepted only some");
    expect(run.result).toBeUndefined();
    expect(harness.dispatchCronDeliveryMock).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "retains recorded progress when the model stream and announcement both fail (mail=%s)",
    async (sent) => {
      await useRealOutcome();
      harness.mockRunCronFallbackPassthrough();
      const progress = {
        outcome: "progress",
        summary: "12 issues counted.",
      } as const;
      harness.runEmbeddedAgentMock.mockImplementationOnce(async (params) => {
        const invocation = getAgentRunContext(params.runId)?.cronRunsByJobId?.get("test-job");
        if (!invocation) {
          throw new Error("missing scheduled invocation");
        }
        invocation.result = progress;
        if (sent) {
          if (!invocation.scheduledCheck) {
            throw new Error("missing check");
          }
          await runScheduledMail(invocation.scheduledCheck, {}, async () => ({
            details: { delivery: "sent", accepted: ["recipient@example.org"] },
          }));
        }
        return { payloads: [{ text: "Malformed SSE", isError: true }], meta: {} };
      });
      const deliveryError = "No previous channel";
      mockDelivery({
        disposition: { kind: "error", errorKind: "delivery-target", error: deliveryError },
        deliveryAttempted: false,
        deliveryError,
        deliveryState: failedDeliveryState(deliveryError),
      });
      expect(await runTurn({ message: "Send the report with email_send" })).toMatchObject({
        status: "error",
        error: "Malformed SSE",
        result: progress,
        summary: sent
          ? progress.summary + "\nSMTP accepted the email. Do not resend."
          : progress.summary +
            "\nNo email_send receipt recorded for this run. Verify before retrying.",
        delivered: false,
        deliveryError,
      });
    },
  );

  it("publishes a failed recovery's error over the precheck's overflow and keeps it as the run error when delivery is pending", async () => {
    harness.mockRunCronFallbackPassthrough();
    const message = "Auto-compaction could not reach the model provider.";
    harness.runEmbeddedAgentMock.mockImplementationOnce(async (params) => {
      const errorObservation = { failoverReason: "context_overflow" };
      const data = { phase: "finishing", error: "context length exceeded", errorObservation };
      params.onAgentEvent({ stream: "lifecycle", data });
      return {
        payloads: [{ text: "Partial success-looking text" }],
        meta: { error: { kind: "compaction_failure", message } },
      };
    });
    const terminals: Record<string, unknown>[] = [];
    const stop = onAgentEvent((evt) => evt.data.phase === "error" && terminals.push(evt.data));
    mockDelivery({
      disposition: { kind: "pending" },
      deliveryError: "delivery failed",
      summary: "Pending child summary",
      outputText: "Pending child output",
    });
    const result = await runTurn().finally(stop);
    const notice = { error: message, errorNotice: message, errorObservation: undefined };
    expect(terminals).toEqual([expect.objectContaining(notice)]);
    const expectedError = `cron isolated run failed: ${message}`;
    expectObjectFields(result, {
      status: "error",
      error: expectedError,
      outputText: expectedError,
      delivered: undefined,
      deliveryError: undefined,
    });
    expect(result.diagnostics?.entries).toContainEqual(
      expect.objectContaining({ source: "agent-run", message: expectedError }),
    );
  });

  it.each([false, true])(
    "preserves tool-error status for silent replies (error: %s)",
    async (failed) => {
      await useRealOutcome();
      mockAgentRun({
        payloads: failed ? [{ text: "⚠️ 🛠️ Bash failed: mount unavailable", isError: true }] : [],
        meta: { terminalReply: { disposition: "silent" } },
      });
      const result = await runTurn();
      expectObjectFields(result, {
        status: failed ? "error" : "ok",
        error: failed ? expect.stringContaining("Bash failed") : undefined,
      });
    },
  );

  it.each([true, false])("hands off a silent run only to a collector (%s)", async (collect) => {
    await useRealOutcome();
    mockChildRun([{ text: "NO_REPLY" }], collect, { terminalReply: { disposition: "silent" } });
    mockDelivery(collect ? { disposition: { kind: "error", error: "child timed out" } } : {});
    const result = await runTurn();
    expectObjectFields(result, { status: collect ? "error" : "ok" });
    expect(harness.dispatchCronDeliveryMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ spawnOnlyHandoff: collect }),
    );
  });

  it("preserves structured-parent delivery failures after accepting a child", async () => {
    const mediaPayload = { mediaUrl: "https://example.invalid/chart.png" };
    const error = "Structured message failed";
    mockChildRun([mediaPayload]);
    await useRealOutcome();
    harness.resolveCronDeliveryPlanMock.mockReturnValue({
      requested: true,
      mode: "announce",
      channel: "messagechat",
      to: "test-target",
    });
    mockDelivery({
      deliveryError: error,
      deliveryState: failedDeliveryState(error),
      deliveryPayloads: [mediaPayload],
    });
    const result = await runTurn();
    expect(harness.dispatchCronDeliveryMock).toHaveBeenCalledWith(
      expect.objectContaining({ spawnOnlyHandoff: false }),
    );
    expectObjectFields(result, { status: "ok", deliveryError: error });
  });

  it("records a silently completed report as successful after a final read is rate-limited", async () => {
    const { buildEmbeddedRunPayloads } =
      await import("../../agents/embedded-agent-runner/run/payloads.js");
    await useRealOutcome();
    harness.mockRunCronFallbackPassthrough();
    const delivery = { mode: "none" as const, channel: "topicchat", to: "room#42", threadId: 42 };
    harness.resolveCronDeliveryPlanMock.mockReturnValue({ ...delivery, requested: false });
    harness.resolveDeliveryTargetMock.mockResolvedValue({ ...delivery, ok: true });
    const messagingToolSentTargets = [
      {
        tool: "message",
        provider: "topicchat",
        to: "room#42",
        threadId: "42",
        text: "Daily report",
      },
    ];
    const payloads = buildEmbeddedRunPayloads({
      assistantTexts: ["NO_REPLY"],
      lastAssistant: undefined,
      isCronTrigger: true,
      sessionKey: "cron:delivered-report",
      verboseLevel: "off",
      didSendViaMessagingTool: true,
      messagingToolSentTargets,
      lastToolError: {
        toolName: "codex_apps.slack.slack_read_thread",
        error: "429 RATE_LIMITED",
        mutatingAction: false,
      },
    });
    harness.runEmbeddedAgentMock.mockResolvedValue({
      payloads,
      didSendViaMessagingTool: true,
      messagingToolSentTargets,
      meta: {
        agentMeta: { usage: { input: 10, output: 20 } },
        terminalReply: { disposition: "silent" },
      },
    });

    const result = await runTurn({
      job: {
        id: "delivered-report",
        delivery,
      },
      sessionKey: "cron:delivered-report",
    });

    expectObjectFields(result, {
      status: "ok",
      error: undefined,
      delivered: true,
      replyDisposition: "silent",
    });
  });
});
