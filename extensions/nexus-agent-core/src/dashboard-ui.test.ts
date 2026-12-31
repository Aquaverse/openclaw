// The Dashboard page: the greeting, the six numbers, what waits for a decision, what is blocked or overdue, what changed
// last, and the two side blocks. Every number and row is a link into the page that acts on it.
import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { CounterpartSummary } from "./counterpart/types.js";
import { renderDashboard, type DashboardData } from "./dashboard-ui.js";
import type { DecisionRecord } from "./store/decision-types.js";
import type { WorkView } from "./store/work-facts.js";
import type { WorkCounts } from "./work-ui.js";

const NOW = new Date("2026-11-19T09:30:00+08:00").getTime();

const counts: WorkCounts = {
  total: 7,
  hiddenCount: 0,
  counts: { needs_you: 2, blocked: 1, in_progress: 2, done: 1, ended_incomplete: 1 },
};

const work = (
  id: string,
  primary: keyof WorkCounts["counts"],
  over: Partial<WorkView> = {},
): WorkView =>
  ({
    work: {
      ownerId: "o",
      id,
      title: `工作 ${id}`,
      requestText: null,
      outcomeText: null,
      migratedOutcome: null,
      hidden: false,
      revision: 1,
      lifecycle: "live",
      createdAt: NOW - 4000,
      updatedAt: NOW - 1000,
    },
    state: { primary, flags: [], reasons: [], nextStep: { kind: "none" }, evaluationVersion: 1 },
    goalId: null,
    tasks: [],
    openPrerequisites: 0,
    outcome: null,
    terminal: null,
    ...over,
  }) as WorkView;

const decision = (id: string, over: Partial<DecisionRecord> = {}): DecisionRecord =>
  ({
    id,
    taskId: "t1",
    decisionType: "approve",
    riskTier: "high",
    question: "要不要把这笔钱放出去？",
    facts: { 金额: "12 万", 对方: "客户 A" },
    options: [],
    unknowns: [],
    policies: [],
    authorityHash: "h",
    taskRevision: 1,
    requiredDecider: null,
    deadlineAt: NOW + 86_400_000,
    status: "pending",
    resolution: null,
    resolutionSource: null,
    resolvedBy: null,
    resolvedAt: null,
    coreApprovalState: "pending",
    sessionKey: null,
    runId: null,
    toolCallId: null,
    effectKind: "external",
    chosenActionId: null,
    actionIds: [],
    ...over,
  }) as DecisionRecord;

const person = (id: string, name: string, needs: number, overdue: number): CounterpartSummary =>
  ({
    id,
    displayName: name,
    needsConfirmation: needs,
    overdue,
    relation: { relation: "client", scopeLabel: "华东" },
  }) as CounterpartSummary;

const data = (over: Partial<DashboardData> = {}): DashboardData => ({
  counts,
  works: [work("w1", "needs_you"), work("w2", "blocked"), work("w3", "in_progress")],
  decisions: [decision("d1")],
  counterparts: [person("cp1", "钱经理", 2, 1)],
  now: NOW,
  ...over,
});

describe("the Dashboard", () => {
  it("accounts for ended work without counting it as overdue", () => {
    const html = renderDashboard(
      data({
        counts: {
          total: 4,
          hiddenCount: 0,
          counts: { needs_you: 0, blocked: 0, in_progress: 0, done: 0, ended_incomplete: 4 },
        },
        works: [1, 2, 3, 4].map((n) => work(String(n), "ended_incomplete")),
        decisions: [],
        counterparts: [],
      }),
      { lang: "zh" },
    );
    assert.match(html, /0 项已逾期/);
    assert.match(html, /没有受阻或逾期的工作/);
    assert.match(html, /state=ended_incomplete"><span class="ea-kv">4<\/span>/);
  });

  it("counts only overdue live work and includes it once in attention", () => {
    const timed = (id: string, primary: WorkView["state"]["primary"], at: number) => {
      const view = work(id, primary);
      return { ...view, state: { ...view.state, nextStep: { kind: "wait_until" as const, at } } };
    };
    const html = renderDashboard(
      data({
        works: [
          timed("late", "in_progress", NOW - 1),
          timed("done", "done", NOW - 1),
          timed("later", "in_progress", NOW + 1),
          timed("blocked", "blocked", NOW - 1),
        ],
      }),
      { lang: "en" },
    );
    assert.match(html, /2 overdue/);
    assert.equal(html.match(/class="ea-attn /g)?.length, 2);
    assert.match(html, /class="ea-attn needs nx-s-in_progress" href="nexus-nav:\/works\/late"/);
  });

  it("greets with the hour, sums the day, and links into the workbench", () => {
    const html = renderDashboard(data(), { lang: "zh" });
    assert.match(html, /class="ea-page"/);
    assert.match(html, /早上好/);
    assert.match(html, /11 月 19 日/);
    assert.match(html, /1 项待你决策/);
    assert.match(html, /2 项进行中/);
    assert.match(html, /href="nexus-nav:\/works"/);
    assert.match(html, /打开工作台/);
  });

  it("shows the six numbers, each one a link into the list that acts on it", () => {
    const html = renderDashboard(data(), { lang: "zh" });
    assert.match(html, /class="ea-kpi warn" href="nexus-nav:\/works\?state=needs_you"/);
    assert.match(html, /class="ea-kpi bad" href="nexus-nav:\/works\?state=blocked"/);
    assert.match(html, /class="ea-kpi ok" href="nexus-nav:\/works\?state=in_progress"/);
    assert.match(html, /class="ea-kpi" href="nexus-nav:\/works\?state=done"/);
    assert.match(html, /class="ea-kpi" href="nexus-nav:\/works"/);
    assert.match(html, /待你决策/);
    assert.match(html, /全部工作/);
  });

  it("puts the waiting decision first, with its facts, risk and deadline", () => {
    const html = renderDashboard(data(), { lang: "zh" });
    assert.match(html, /href="nexus-nav:\/tasks\/t1"/);
    assert.match(html, /要不要把这笔钱放出去/);
    assert.match(html, /金额 12 万 · 对方 客户 A/);
    assert.match(html, /风险 高/);
    assert.match(html, /class="ea-meta"/);
  });

  it("lists what is blocked before what waits for the person, and the recent works", () => {
    const html = renderDashboard(data(), { lang: "zh" });
    const blocked = html.indexOf("工作 w2");
    const needs = html.indexOf("工作 w1");
    assert.ok(blocked >= 0 && needs >= 0, "both attention cards are drawn");
    assert.ok(blocked < needs, "the blocked work comes first");
    assert.match(html, /class="ea-row nx-s-in_progress" href="nexus-nav:\/works\/w3"/);
  });

  it("draws collaboration reminders without restoring the hidden goals summary", () => {
    const html = renderDashboard(data(), { lang: "zh" });
    assert.doesNotMatch(html, /nexus-nav:\/goals/);
    assert.match(html, /href="nexus-nav:\/people\/cp1"/);
    assert.match(html, /2 项待确认 · 1 项逾期/);
    assert.match(html, /class="ea-person-avatar">钱</);
    assert.match(html, /class="ea-line-role">华东</);
  });

  it("says what is empty instead of drawing a blank block", () => {
    const empty: Partial<DashboardData> = {
      decisions: [],
      works: [],
      counterparts: [],
      counts: {
        total: 0,
        hiddenCount: 0,
        counts: { needs_you: 0, blocked: 0, in_progress: 0, done: 0, ended_incomplete: 0 },
      },
    };
    const html = renderDashboard(data(empty), { lang: "en" });
    assert.match(html, /Nothing needs your decision right now/);
    assert.match(html, /Nothing is blocked or overdue/);
    assert.match(html, /No work yet/);
    assert.match(html, /Nobody you work with has anything waiting/);
  });
});

it("separates the preview limit from the full attention list and keeps people filtered", () => {
  const works = Array.from({ length: 7 }, (_, i) =>
    work(String(i), i < 5 ? "needs_you" : "blocked"),
  );
  const input = {
    ...data(),
    works,
    decisions: [],
    counts: { ...counts, total: 7, counts: { ...counts.counts, needs_you: 5, blocked: 2 } },
  };
  const html = renderDashboard(input, { lang: "zh" });
  assert.match(html, /需要关注<\/h2><span class="ea-n">7/);
  assert.match(html, /仅显示前 6 项/);
  assert.equal(html.match(/class="ea-attn /g)?.length, 6);
  assert.match(html, /people\?seg=attention/);
  assert.equal(html.match(/works\?state=needs_you/g)?.length, 1);
  assert.doesNotMatch(
    renderDashboard(
      {
        ...input,
        works: works.slice(0, 6),
        counts: { ...counts, counts: { ...counts.counts, needs_you: 5, blocked: 1 } },
      },
      { lang: "zh" },
    ),
    /仅显示前/,
  );
});

it.each([2, 1])("keeps %i ordinary requests separate from an empty decision queue", (n) => {
  const html = renderDashboard(
    data({
      decisions: [],
      works: Array.from({ length: n }, (_, i) => work(String(i), "needs_you")),
      counts: { ...counts, total: n, counts: { ...counts.counts, needs_you: n } },
    }),
    { lang: "zh" },
  );
  assert.equal(html.match(/works\?state=needs_you/g)?.length, 1);
  assert.ok(html.includes(`<span class="ea-kv">${n}</span><span class="ea-kl">待你处理</span>`));
  assert.doesNotMatch(html, /待我决策/);
});
