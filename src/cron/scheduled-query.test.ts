import { expect, it } from "vitest";
import { HEARTBEAT_PROMPT } from "../auto-reply/heartbeat.js";
import { DEFAULT_PROACTIVE_PROMPT } from "./default-proactive-prompt.js";
import { isScheduledAcknowledgement } from "./scheduled-acknowledgement.js";
import { scheduledCompletionError } from "./scheduled-completion.js";
import { createScheduledCheck, missingQueries, observeScheduledTool } from "./scheduled-query.js";

it.each([
  "每小时汇总 Gmail 和 IMAP 新邮件的模拟测试。仅回复 AP157-RUN-OK，禁止调用工具、访问邮箱、读写数据或发送通知",
  "Simulate a Gmail inbox check. Only reply OK. Do not use tools.",
  HEARTBEAT_PROMPT,
  DEFAULT_PROACTIVE_PROMPT,
  "提醒我检查收件箱",
  "每天 09:00 提醒我查询工单",
  "Please remind me to check GitHub issues",
  "撰写一封介绍如何查询订单的邮件",
  "Write a poem about the weather",
  "检查下面文字的语法",
  "生成一句鼓励的话",
  "NO_REPLY",
])("keeps text and reminders tool-optional: %s", (goal) => {
  expect(missingQueries(createScheduledCheck(goal, false))).toEqual([]);
});

it.each([
  ["模拟测试后实际查询邮箱，仅回复结果", "email_search"],
  [
    "每小时汇总 Gmail 新邮件的模拟测试。仅回复 OK，禁止调用工具。然后查询 GitHub issues",
    "github_read",
  ],
  ["查询真实邮箱然后执行日报的模拟测试。仅回复 OK，禁止调用工具", "email_search"],
  ["汇总新邮件的模拟测试。仅回复 NO_REPLY，禁止调用工具", "email_search"],
  ["今天的天气", "weather"],
  ["Check queue.", "queue_list"],
  ["查询未处理工单", "helpdesk_search"],
  ["Fetch weather for today", "web_search"],
  ["检查收件箱并发送日报", "email_search"],
  ["检查日历", "calendar_list_events"],
  ["读取 Google Sheets 并写入结果", "google_sheets_values_get"],
  ["监控推文", "x_search"],
  ["查看网站更新", "web_fetch"],
  ["检查订单", "mcp__store__list_orders"],
])("requires actual results for %s", (goal, tool) => {
  const state = createScheduledCheck(goal, false);
  for (const name of [
    "automations",
    "email_send",
    "google_sheets_values_update",
    "read",
    "memory_search",
    "sessions_list",
  ]) {
    observeScheduledTool(state, name, { path: "/project/SKILL.md" }, {}, true);
  }
  observeScheduledTool(state, tool, {}, undefined, false);
  observeScheduledTool(state, tool, {}, { partial: true }, true);
  expect(missingQueries(state)).toHaveLength(1);
  observeScheduledTool(state, tool, {}, {}, true);
  expect(missingQueries(state)).toEqual([]);
});

it("does not treat a write, a wrong source or partial coverage as a successful multi-source check", () => {
  const state = createScheduledCheck("查询邮箱和 Google Sheets，汇总后发送邮件", false);
  observeScheduledTool(state, "web_search", {}, {}, true);
  observeScheduledTool(state, "google_sheets_values_update", {}, {}, true);
  expect(missingQueries(state)).toEqual(["mail", "sheets"]);
  observeScheduledTool(state, "gmail_read", {}, {}, true);
  expect(missingQueries(state)).toEqual(["sheets"]);
  observeScheduledTool(state, "google_sheets_values_get", {}, {}, true);
  expect(missingQueries(state)).toEqual([]);
});

it("checks legacy commands and connected GitHub queries against the requested repository", () => {
  const goal = "执行 gh issue list --repo team/project，没有变化 NO_REPLY";
  const state = createScheduledCheck(goal, false);
  const command = "gh issue list --repo team/project";
  const completed = { exitCode: 0, status: "completed" };
  for (const cmd of ["echo ok", command + " || true", "gh issue list --repo other/project"]) {
    observeScheduledTool(state, "exec", { command: cmd }, completed, true);
  }
  observeScheduledTool(state, "exec", { command }, { ...completed, exitCode: 1 }, true);
  observeScheduledTool(state, "github_search", { repository: "other/project" }, {}, true);
  expect(missingQueries(state)).toEqual(["github"]);
  observeScheduledTool(state, "exec", { command }, completed, true);
  expect(missingQueries(state)).toEqual([]);
  const next = createScheduledCheck(goal, false);
  expect(missingQueries(next)).toEqual(["github"]);
  observeScheduledTool(next, "github_search", { repository: "TEAM/project" }, {}, true);
  expect(missingQueries(next)).toEqual([]);
});
it("only treats whole policy acknowledgements as empty", () => {
  expect(
    isScheduledAcknowledgement("**收到，后续我会按照最新的 AskPepio 规范执行。**", "检查邮件"),
  ).toBe(true);
  expect(
    isScheduledAcknowledgement("收到，我会遵循更新后的 AskPepio 规范继续执行。", "检查邮件"),
  ).toBe(true);
  expect(isScheduledAcknowledgement("收到，查到三封新邮件。", "检查邮件")).toBe(false);
  expect(isScheduledAcknowledgement("OK", "reply exactly OK")).toBe(false);
});

it("separates failed reads, reported blockers and complete, same-filter pages", () => {
  const command = "gh issue list --repo team/project --assignee alice";
  const check = createScheduledCheck(command, false);
  const params = { check, runId: "test", goal: command, payloads: [], pending: false };
  expect(scheduledCompletionError(params)).toContain("no verified");
  observeScheduledTool(check, "exec", { command }, { status: "completed", exitCode: 1 }, false);
  expect(scheduledCompletionError(params)).toContain("failed lookup");
  for (const outcome of ["blocked", "needs_attention"] as const) {
    expect(
      scheduledCompletionError({ ...params, result: { outcome, summary: "Connection reset" } }),
    ).toBeUndefined();
  }
  const query = { repository: "team/project", assignee: "alice", kind: "issue", state: "open" };
  observeScheduledTool(check, "github_search", query, { nextPage: 2 }, true);
  observeScheduledTool(
    check,
    "github_search",
    { ...query, assignee: "bob", page: 2 },
    { nextPage: null },
    true,
  );
  observeScheduledTool(check, "github_search", { ...query, page: 3 }, { nextPage: null }, true);
  expect(missingQueries(check)).toEqual(["github"]);
  observeScheduledTool(check, "github_search", { ...query, page: 2 }, { nextPage: null }, true);
  expect(scheduledCompletionError(params)).toBeUndefined();
});

it.each([
  ["汇总收件箱最新邮件并写入 Google Sheets，然后检查日历", ["mail", "calendar"]],
  ["查询订单并通过邮件发送结果", ["lookup"]],
  ["检查 Google Sheets 并将结果发送到邮箱", ["sheets"]],
  ["Check today's calendar and email the summary", ["calendar"]],
  ["读取邮件并检查 Google Sheets", ["mail", "sheets"]],
  ["生成一份今日 X 日报，查询最新推文", ["social"]],
  ["查询 Telegram 群聊和邮件", ["mail", "telegram"]],
  ["每天提醒我查看收件箱", []],
  ["根据以下内容写一封邮件，提醒客户查看订单", []],
])("distinguishes sources from delivery: %s", (goal, expected) => {
  expect(createScheduledCheck(goal, false).required).toEqual(expected);
});

it.each([
  ["查询收件箱", "mcp__gmail__search_messages", {}],
  ["读取 Google Sheets", "mcp__google_sheets__get_values", {}],
  ["查看 X 日报", "message", { action: "read", channel: "x" }],
  ["查询 Telegram 群聊和邮件", "message", { action: "read", channel: "telegram" }],
  ["读取电子表格", "web_fetch", { url: "https://docs.google.com/spreadsheets/d/example" }],
])("accepts equivalent connector reads for %s", (goal, tool, args) => {
  const check = createScheduledCheck(goal, false);
  observeScheduledTool(check, tool, args, {}, true);
  expect(missingQueries(check)).toEqual(goal.includes("Telegram") ? ["mail"] : []);
});

it("rejects pending and partial results even after an earlier successful read", () => {
  const check = createScheduledCheck("检查邮箱和日历", false);
  observeScheduledTool(check, "gmail_search", {}, {}, true);
  observeScheduledTool(check, "calendar_list", {}, { status: "pending" }, true);
  observeScheduledTool(check, "gmail_search", {}, { incompleteSearch: true }, true);
  expect(missingQueries(check)).toEqual(["mail", "calendar"]);
  observeScheduledTool(check, "gmail_search", {}, {}, true);
  expect(missingQueries(check)).toEqual(["calendar"]);
});

it("keeps a successful nested connector read when the failed parent command finishes", () => {
  const command = "gh issue list --repo team/project";
  const check = createScheduledCheck(command, false);
  check.githubFallbackCallId = "outer";
  observeScheduledTool(
    check,
    "github_search",
    { repository: "team/project" },
    { nextPage: null },
    true,
  );
  observeScheduledTool(
    check,
    "exec",
    { command },
    { status: "completed", exitCode: 1 },
    false,
    "outer",
  );
  expect(missingQueries(check)).toEqual([]);
  observeScheduledTool(
    check,
    "exec",
    { command },
    { status: "completed", exitCode: 1 },
    false,
    "later",
  );
  expect(missingQueries(check)).toEqual(["github"]);
});

it("verifies automation history through runs only, never via the result recorder", () => {
  const check = createScheduledCheck("查询自动化的运行历史", false);
  for (const action of ["record_result", "list", "scratch_get"]) {
    observeScheduledTool(check, "automations", { action }, { ok: true }, true);
  }
  expect(missingQueries(check)).toEqual(["automation"]);
  observeScheduledTool(check, "automations", { action: "runs" }, { ok: true }, true);
  expect(missingQueries(check)).toEqual([]);
});

it("requires each requested channel but ignores notification destinations", () => {
  const check = createScheduledCheck(
    "查询 Telegram 和 Slack 的群聊，通过 WhatsApp 发送日报",
    false,
  );
  observeScheduledTool(check, "message", { action: "read", channel: "telegram" }, {}, true);
  expect(missingQueries(check)).toEqual(["slack"]);
  observeScheduledTool(check, "message", { action: "send", channel: "slack" }, {}, true);
  expect(missingQueries(check)).toEqual(["slack"]);
  observeScheduledTool(check, "slack_history", {}, {}, true);
  expect(missingQueries(check)).toEqual([]);
});

it("accepts only the successful identity-guarded gh list for the requested login and repository", () => {
  const command =
    "gh api user --jq .login | grep -Fx alice && gh issue list --repo team/project --state open --assignee alice --limit 1000 --json number,title,url,labels,updatedAt,assignees --jq 'map({number,title,updatedAt})'";
  const state = createScheduledCheck(
    "只读 gh issue list --repo team/project --assignee alice",
    false,
  );
  const done = { status: "completed", exitCode: 0 };
  for (const bad of [
    command + " || true",
    command.replace("alice", "bob"),
    command.replace("project", "other"),
    command.replace("--assignee alice", "--assignee bob"),
    command.replace("grep -Fx", "echo"),
    command + "; echo ok",
  ]) {
    observeScheduledTool(state, "exec", { command: bad }, done, true);
    expect(missingQueries(state)).toEqual(["github"]);
  }
  observeScheduledTool(state, "exec", { command }, { ...done, spillTruncated: true }, true);
  expect(missingQueries(state)).toEqual(["github"]);
  observeScheduledTool(state, "exec", { command }, done, true);
  expect(missingQueries(state)).toEqual([]);
});

it("requires the plan source and rejects unverified Sheets writes even after a successful read", () => {
  const goal = "根据 GitHub 整理项目计划，写入 Google Sheets";
  const check = createScheduledCheck(goal, false);
  const params = { check, runId: "plan", goal, payloads: [], pending: false };
  expect(missingQueries(check)).toEqual(["github"]);
  observeScheduledTool(check, "github_search", {}, {}, true);
  expect(scheduledCompletionError({ ...params, text: "已完成" })).toContain("sheets");
  const verified = () =>
    observeScheduledTool(
      check,
      "google_sheets_values_update",
      { range: "Plan!A1" },
      { verifiedRange: "Plan!A1" },
      true,
    );
  verified();
  expect(scheduledCompletionError({ ...params, text: "已完成" })).toBeUndefined();
  observeScheduledTool(check, "google_sheets_values_update", { range: "Plan!A1" }, {}, false);
  verified();
  observeScheduledTool(check, "google_sheets_values_get", { range: "Other!A1" }, {}, true);
  expect(scheduledCompletionError({ ...params, text: "NO_REPLY" })).toContain("sheets");
});

it.each([
  { status: "quota_exceeded" },
  { status: "rate_limited" },
  { status: "partial" },
  { nextPageToken: "more" },
  { meta: { next_token: "more" } },
])("does not certify an incomplete social report after a prior success: %j", (details) => {
  const check = createScheduledCheck("查询今天的推文", false);
  const read = (result: Record<string, unknown>) =>
    observeScheduledTool(check, "twitter_search", {}, result, true);
  read({ status: "ok" });
  read(details);
  expect(missingQueries(check)).toEqual(["social"]);
  read({ status: "ok", nextPageToken: "" });
  expect(missingQueries(check)).toEqual([]);
});

it.each([
  "提醒我更新 Google Sheets",
  "不要写入 Google Sheets",
  "仅当有变化时写入 Google Sheets",
  "Draft instructions to update Google Sheets",
  "Update Google Sheets if changed",
])("does not demand a write for %s", (goal) => {
  expect(createScheduledCheck(goal, false).unverifiedSheetWrite).toBeFalsy();
});

it("does not replay a write after a late provider or network failure", async () => {
  const { protectScheduledEffects } = await import("./isolated-agent/run-invocation.js");
  const { resolveTransientCronRetryDecision } = await import("./service/timer-trigger.js");
  const check = createScheduledCheck("写入 Google Sheets", false);
  const retry = (reason?: "rate_limit" | "overloaded") =>
    resolveTransientCronRetryDecision({
      consecutiveErrors: 1,
      error: "ECONNRESET",
      errorClassification: protectScheduledEffects(
        check,
        reason ? { kind: "reason", reason } : undefined,
      ),
    });
  expect(retry("rate_limit")).toMatchObject({ retryable: true, backoffMs: 65000 });
  observeScheduledTool(
    check,
    "google_sheets_values_update",
    { range: "Plan!A1" },
    { verifiedRange: "Plan!A1" },
    true,
  );
  expect(retry("rate_limit").retryable).toBe(false);
  expect(retry("overloaded").retryable).toBe(false);
  expect(retry().retryable).toBe(false);
});

it("requires separate tabs before reporting a multi-sheet update or mailing its report", async () => {
  const { runScheduledMail } = await import("./scheduled-mail.js");
  const goal = "更新 Google Sheets 的三张工作表，然后发送周报";
  const check = createScheduledCheck(goal, false);
  const write = (range: string) =>
    observeScheduledTool(
      check,
      "google_sheets_values_update",
      { spreadsheetId: "book", range },
      { verifiedRange: range },
      true,
    );
  write("Plan!A1");
  write("'Plan'!B2");
  write("Actual!A1");
  write("B2");
  const result = () =>
    scheduledCompletionError({
      check,
      goal,
      runId: "weekly",
      text: "已完成",
      payloads: [],
      pending: false,
    });
  expect(result()).toContain("sheets");
  let sends = 0;
  const send = async () => {
    sends++;
    return { details: { delivery: "sent", accepted: ["qa@example.org"] } };
  };
  await expect(runScheduledMail(check, {}, send)).rejects.toThrow("incomplete");
  expect(sends).toBe(0);
  write("Review!A1");
  expect(result()).toBeUndefined();
  await runScheduledMail(check, {}, send);
  await expect(runScheduledMail(check, {}, send)).rejects.toThrow("Do not repeat");
  expect(sends).toBe(1);
});

it("keeps an explicit write requirement when a different action is forbidden", () => {
  expect(
    createScheduledCheck("更新 Google Sheets 两张表，不要发邮件", false).sheetTargets?.required,
  ).toBe(2);
  expect(
    createScheduledCheck("Update Google Sheets, do not send mail", false).unverifiedSheetWrite,
  ).toBe("pending");
});

it("does not count an empty update or a partial receipt as a completed sheet sync", () => {
  const goal = "更新 Google Sheets 的三张关联工作表";
  for (const gap of [
    { updatedRows: 0 },
    { updatedCells: 0 },
    { partial: true },
    { incomplete: true },
  ]) {
    const check = createScheduledCheck(goal, false);
    for (const tab of ["Ledger", "Plan", "Daily"]) {
      const range = tab + "!A1";
      observeScheduledTool(
        check,
        "google_sheets_values_update",
        { spreadsheetId: "book", range },
        { verifiedRange: range, ...(tab === "Plan" ? gap : {}) },
        true,
      );
    }
    expect(
      scheduledCompletionError({
        check,
        goal,
        runId: "test",
        text: "已完成",
        payloads: [],
        pending: false,
      }),
    ).toContain("sheets");
  }
});
