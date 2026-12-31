import { Type } from "typebox";
import { expect, it, vi } from "vitest";
import { scheduledMailStatus } from "../cron/scheduled-mail.js";
import { createScheduledCheck, observeScheduledTool } from "../cron/scheduled-query.js";
import { registerAgentRunContext, clearAgentRunContext } from "../infra/agent-run-registry.js";
import {
  initializeGlobalHookRunner,
  resetGlobalHookRunner,
} from "../plugins/hook-runner-global.js";
import { createMockPluginRegistry } from "../plugins/hooks.test-fixtures.js";
import { wrapToolWithBeforeToolCallHook } from "./agent-tools.before-tool-call.js";

const goal = "查询 GitHub issues，然后发送日报，使用 email_send";
const message = { to: ["test@example.org"], subject: "Report", text: "12 issues" };
function fixture(runId: string) {
  const check = createScheduledCheck(goal, false);
  registerAgentRunContext(runId, {
    sessionKey: "agent:main:cron:" + runId,
    cronRunsByJobId: new Map([
      [runId, { scheduledCheck: check, nextCheckEnabled: false, assertCurrent: () => {} }],
    ]),
  });
  const send = vi.fn(async () => ({
    content: [],
    details: { delivery: "sent", accepted: message.to, messageId: "synthetic" },
  }));
  const tool = wrapToolWithBeforeToolCallHook(
    {
      name: "email_send",
      label: "Send",
      description: "Send",
      parameters: Type.Object({
        account: Type.Optional(Type.String()),
        to: Type.Array(Type.String()),
        subject: Type.String(),
        text: Type.String(),
      }),
      execute: send,
    },
    { runId, trigger: "cron" },
  );
  return { check, send, tool };
}
it("only sends a verified report once and keeps identical mail independent across runs", async ({
  onTestFinished,
}) => {
  for (const id of ["first-mail", "other-mail"]) {
    const { tool, send, check } = fixture(id);
    onTestFinished(() => clearAgentRunContext(id));
    observeScheduledTool(check, "github_search", {}, { partial: true }, true);
    await expect(tool.execute("partial", message)).rejects.toThrow(/incomplete/);
    expect(send).not.toHaveBeenCalled();
    observeScheduledTool(check, "github_search", {}, {}, true);
    await tool.execute("full", message);
    await expect(tool.execute("again", message)).rejects.toThrow(/repeat/);
    expect(send).toHaveBeenCalledTimes(1);
    expect(check.replayUnsafe).toBe(true);
  }
});
it("keeps an ambiguous SMTP result from being retried", async ({ onTestFinished }) => {
  const id = "ambiguous-mail";
  const { tool, send, check } = fixture(id);
  onTestFinished(() => clearAgentRunContext(id));
  observeScheduledTool(check, "github_search", {}, {}, true);
  send.mockRejectedValueOnce(new Error("connection reset"));
  await expect(tool.execute("first", message)).rejects.toThrow();
  await expect(tool.execute("retry", message)).rejects.toThrow(/repeat/);
  expect(send).toHaveBeenCalledTimes(1);
});
it("allows account correction but prevents repeats via aliases or reordered recipients", async ({
  onTestFinished,
}) => {
  const id = "account-mail";
  const { tool, send, check } = fixture(id);
  onTestFinished(() => clearAgentRunContext(id));
  observeScheduledTool(check, "github_search", {}, {}, true);
  send.mockRejectedValueOnce(new Error("Multiple configured email accounts match undefined: a, b"));
  await expect(tool.execute("choose", message)).rejects.toThrow(/Multiple/);
  expect(scheduledMailStatus(check)).toBeUndefined();
  await tool.execute("chosen", {
    ...message,
    account: "team",
    to: ["a@example.org", "b@example.org"],
  });
  await expect(
    tool.execute("alias", {
      ...message,
      account: "team@example.org",
      to: ["b@example.org", " a@example.org "],
    }),
  ).rejects.toThrow(/repeat/);
  expect(scheduledMailStatus(check)?.failed).toBe(false);
  expect(send).toHaveBeenCalledTimes(2);
});

it("reports a policy refusal before dispatch and never fabricates SMTP activity", async ({
  onTestFinished,
}) => {
  const id = "policy-mail";
  initializeGlobalHookRunner(
    createMockPluginRegistry([
      {
        hookName: "before_tool_call",
        handler: () => ({ block: true, blockReason: "Outbound mail denied" }),
      },
    ]),
  );
  onTestFinished(() => resetGlobalHookRunner());
  const { tool, send, check } = fixture(id);
  onTestFinished(() => clearAgentRunContext(id));
  observeScheduledTool(check, "github_search", {}, {}, true);
  expect(await tool.execute("denied", message)).toMatchObject({
    details: { status: "blocked", reason: "Outbound mail denied" },
  });
  expect(send).not.toHaveBeenCalled();
  expect(scheduledMailStatus(check)).toBeUndefined();
});
