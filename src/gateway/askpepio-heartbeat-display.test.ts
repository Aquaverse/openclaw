import { expect, it } from "vitest";
import { projectAgentHarnessTranscriptMessageForDisplay } from "../agents/harness/transcript-visibility.js";
import { buildSessionEventContext } from "../auto-reply/reply/session-event-context.js";
import { waitForSessionTranscriptProjection } from "../config/sessions/session-accessor.js";
import { replaceTranscriptEvents } from "../config/sessions/session-accessor.sqlite-transcript-write.test-support.js";
import { makeCronJob } from "../cron/delivery.test-helpers.js";
import { TEST_SCHEDULED_OCCURRENCE } from "../cron/scheduled-occurrence.test-support.js";
import { normalizeInputProvenance } from "../sessions/input-provenance.js";
import {
  createNestedToolActivity,
  readOwnNestedToolActivity,
} from "../sessions/nested-tool-activity.js";
import { projectChatDisplayMessagesWithState } from "./chat-display-projection.js";
import {
  historyTarget,
  messageEvent,
  withHistoryState,
  expectMessageIds,
} from "./session-history-events.test-support.js";
import { readIncrementalChatHistoryTail } from "./session-history-tail.js";
import * as readers from "./session-transcript-readers.js";

function tool(runId: string, action: string) {
  return createNestedToolActivity({
    runId,
    scopeId: "attempt",
    afterEntryId: "parent",
    startOrder: 0,
    parentToolCallId: "dispatch",
    toolCallId: action,
    toolName: "automations",
    input: { action },
    result: { content: [] },
    isError: false,
    startedAt: 1,
    timestamp: 2,
  });
}

const notification = {
  role: "assistant",
  content: [{ type: "text", text: "Report ready" }],
  timestamp: 4,
};
const input = {
  role: "user",
  display: false,
  provenance: { kind: "internal_system", sourceTool: "cron_execution", jobId: "job" },
  content:
    "[cron:job heartbeat-main] Review your automation scratch checklist and relevant session context. Do not infer or repeat old tasks from prior conversations. Take useful action only when needed. Use NO_REPLY when there is nothing to tell the user.\nCurrent time: today",
};
const rows = [
  input,
  {
    role: "assistant",
    display: false,
    __openclaw: { runId: "system" },
    content: [],
    stopReason: "toolUse",
  },
  { ...tool("system", "scratch_get"), __openclaw: { id: "scratch" } },
  { ...tool("system", "record_result"), __openclaw: { id: "record" } },
  {
    role: "assistant",
    display: false,
    content: [{ type: "text", text: "NO_REPLY" }],
    stopReason: "stop",
  },
];
it("filters historical heartbeat tools by run while preserving notifications and user automations", () => {
  expect(projectChatDisplayMessagesWithState(rows)).toMatchObject({ messages: [], activity: [] });
  const user = { ...tool("user", "record_result"), __openclaw: { id: "user-call" } };
  const visible = projectChatDisplayMessagesWithState([...rows, notification, user]);
  expect(visible.messages).toMatchObject([{ content: notification.content }, { runId: "user" }]);
  expect(visible.activity.map((a) => a.messageId)).toEqual(["user-call"]);
  for (const other of [
    { ...input, content: "[cron:job heartbeat-main] My own check", display: true },
    { ...input, provenance: undefined },
  ]) {
    expect(projectChatDisplayMessagesWithState([other, ...rows.slice(1)]).messages).toHaveLength(2);
  }
});

it.each([true, false])(
  "keeps scheduled tool settlement independent of maintenance visibility (%s)",
  (maintenance) => {
    const sessionKey = "agent:main:main";
    const ctx = buildSessionEventContext({
      cfg: {},
      agentId: "main",
      sessionKey,
      text: "Check",
      occurrenceId: "scheduled",
      options: {
        source: "cron",
        scheduledAutomation: {
          ...(maintenance ? { maintenance: true } : {}),
          job: makeCronJob({
            sessionTarget: `session:${sessionKey}`,
            state: { runningAtMs: 1000 },
          }),
          occurrence: TEST_SCHEDULED_OCCURRENCE,
          admissionSource: "operator-schedule",
          assertCurrent() {},
        },
      },
      target: { sessionId: "existing", generation: "current" },
      assertCurrent() {},
    });
    const row = projectAgentHarnessTranscriptMessageForDisplay({
      hidden: false,
      inputProvenance: normalizeInputProvenance(ctx.InputProvenance),
      message: tool("run", "scratch_get"),
    });
    expect(readOwnNestedToolActivity(row)?.details.runId).toBe("run");
    expect(projectChatDisplayMessagesWithState([row]).messages).toHaveLength(0);
  },
);

it("reads through a page starting inside a silent heartbeat to the last real notification", async () => {
  await withHistoryState(async (state) => {
    const readScope = historyTarget(state, "maintenance-page");
    await replaceTranscriptEvents(readScope, [
      { type: "session", version: 3, id: readScope.sessionId },
      messageEvent("notice", notification),
      ...rows.map((row, index) =>
        messageEvent("r" + index, row, index ? "r" + (index - 1) : "notice"),
      ),
    ]);
    await waitForSessionTranscriptProjection(readScope);
    const tail = await readIncrementalChatHistoryTail({
      readers,
      readScope,
      entry: undefined,
      effectiveMaxChars: 8000,
      max: 1,
      maxBytes: 1024 * 1024,
    });
    expectMessageIds(tail.projected, ["notice"]);
  });
});

it("hides only the matching scheduled work, keeping results, errors and ordinary chat intact", () => {
  const scheduled = { ...input, content: "[cron:job heartbeat-main] My own check" };
  const failed = tool("system", "scratch_set");
  failed.details.isError = true;
  const recorded = tool("system", "record_result");
  recorded.details.input = { action: "record_result", outcome: "needs_attention" };
  const blocked = tool("system", "record_result");
  blocked.details.input = { action: "record_result", outcome: "blocked" };
  const approval = tool("system", "exec");
  approval.details.toolName = "exec";
  approval.details.result.details = { status: "approval-pending" };
  const unrelated = tool("other", "record_result");
  const messages = [
    scheduled,
    ...rows.slice(1),
    failed,
    recorded,
    blocked,
    approval,
    unrelated,
    notification,
  ];
  const original = structuredClone(messages);
  const display = projectChatDisplayMessagesWithState(messages);
  expect(display.messages).toMatchObject([
    { runId: "system" },
    { runId: "system" },
    { runId: "system" },
    { runId: "other" },
    { content: notification.content },
  ]);
  expect(display.activity).toEqual([]);
  expect(messages).toEqual(original);
  expect(projectChatDisplayMessagesWithState([scheduled, ...rows.slice(1)])).toMatchObject({
    messages: [],
    activity: [],
  });
});
