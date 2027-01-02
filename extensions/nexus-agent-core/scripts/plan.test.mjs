import assert from "node:assert/strict";
import { test } from "node:test";
import { plan } from "../skills/project-tracker/plan.mjs";
const base = {
  id: "repo#1",
  title: "=1+2",
  source: "github#1",
  at: "2026-12-21T08:00:00Z",
  owner: "A",
  priority: "P1",
  due: "2026-12-24",
  next: "verify",
  status: "进行中",
};
const first = plan({
  events: [base, { ...base, source: "meeting#2" }, { ...base, id: "repo#2", title: "Different" }],
});
const values = first.writes.map((w) => w.values[0].map((v) => v.slice(1)));
test("two sources, one literal row, stable on rerun", () => {
  assert.equal(first.writes.length, 3);
  assert.equal(first.writes[1].values[0][1], "'=1+2");
  assert.equal(first.weekly[0].sources.length, 2);
  assert.deepEqual(plan({ values, events: [base] }).writes, []);
});
test("only updates the original row and preserves other fields", () => {
  const receipts = [
    {
      id: "repo#1",
      owner: "A",
      thread: "mail1",
      recipient: "a@example.org",
      sentId: "1",
      due: base.due,
    },
  ];
  const reply = {
    thread: "mail1",
    sender: "a@example.org",
    id: "repo#1",
    at: "2026-12-22T04:00:00Z",
    reply: true,
    source: "thread#2",
    status: "已完成",
    evidence: "receipt#1",
  };
  const result = plan({ values, receipts, events: [reply, base] });
  assert.deepEqual(
    result.writes.map((w) => w.range),
    ["A2:K2"],
  );
  assert.equal(result.weekly[0].owner, "A");
  assert.equal(result.weekly[0].status, "已完成");
  for (const change of [
    { ...reply, thread: "wrong" },
    { ...reply, id: "unknown" },
    { ...reply, evidence: undefined },
    { ...base, owner: "B" },
    { ...base, id: "other" },
  ]) {
    const blocked = plan({ values, receipts, events: [change] });
    assert.equal(blocked.writes.length, 0);
    assert.ok(blocked.review.length);
  }
  assert.throws(() => plan({ values: [...values, values[1]], events: [] }), /duplicate/);
});
test("historical evidence cannot promote a later completion claim", () => {
  const old = values.map((row) => row.slice());
  old[1][6] = "previous deliverable";
  const result = plan({
    values: old,
    events: [{ id: "repo#1", source: "thread#3", status: " 已完成 ", at: "2026-12-22T09:00:00Z" }],
  });
  assert.equal(result.writes.length, 0);
  assert.equal(result.weekly[0].status, "待核");
});
test("prepare only requested reminders once, skip verified prior deliveries", () => {
  const input = { values, events: [], followUp: ["repo#1", "repo#1"] };
  assert.equal(plan(input).drafts.length, 1);
  assert.equal(
    plan({ ...input, receipts: [{ id: "repo#1", owner: "A", due: base.due, sentId: "1" }] }).drafts
      .length,
    0,
  );
});
test("prior owner's reminder cannot settle the new assignment", () => {
  const receipts = [{ id: base.id, owner: "A", due: base.due, thread: "old", sentId: "1" }];
  const assignment = { id: base.id, owner: "B", source: "assignment", at: "2026-12-22T09:00:00Z" };
  const input = { values, receipts, events: [assignment], followUp: [base.id] };
  assert.equal(plan(input).drafts[0]?.owner, "B");
  const reply = {
    id: base.id,
    source: "reply",
    at: "2026-12-22T10:00:00Z",
    reply: true,
    thread: "old",
    next: "wrong",
  };
  assert.equal(plan({ ...input, events: [assignment, reply] }).writes.length, 0);
  assert.equal(plan({ ...input, events: [{ ...reply, owner: "B" }] }).writes.length, 0);
});

test("persist review separately, suppress tomorrow's reminder and protect custom columns", () => {
  const conflict = plan({ values, events: [{ ...base, status: "阻塞" }] });
  assert.deepEqual(
    conflict.reviewWrites.map((w) => w.range),
    ["A1:M1", "A2:M2"],
  );
  const sheet = values.map((row) => row.slice());
  for (const [i, w] of conflict.reviewWrites.entries()) {
    assert.deepEqual(w.expectedValues, [sheet[i]]);
    assert.deepEqual(w.values[0].slice(0, 11), Array(11).fill(null));
    sheet[i].push(...w.values[0].slice(11).map((c) => c.slice(1)));
  }
  const again = plan({ values: sheet, events: [], followUp: [base.id] });
  assert.equal(again.weekly[0].status, "待核");
  assert.doesNotMatch(again.weekly[0].next, /verify/);
  assert.deepEqual(again.drafts, []);
  assert.deepEqual(again.reviewWrites, []);
  const fixed = plan({
    values: sheet,
    events: [{ ...base, at: "2026-12-24T00:00:00Z", resolved: true }],
  });
  assert.equal(fixed.reviewWrites.length, 1);
  assert.equal(fixed.reviewWrites[0].range, "A2:M2");
  assert.equal(fixed.reviewWrites[0].expectedValues[0][0], base.id);
  assert.deepEqual(fixed.reviewWrites[0].values[0], [...Array(11).fill(null), "", ""]);
  sheet[0][11] = "custom";
  assert.throws(() => plan({ values: sheet, events: [] }), /layout/);
  const missing = plan({ events: [{ ...base, owner: undefined }] });
  assert.equal(missing.weekly[0].status, "待核");
  assert.match(missing.reviewWrites[1].values[0][12], /负责人/);
});

test("ignore a mismatched sender or obsolete reminder and require evidence after write", () => {
  const receipt = {
    id: base.id,
    thread: "t",
    owner: "A",
    due: base.due,
    sentId: "sent",
    recipient: "a@example.org",
  };
  const reply = {
    id: base.id,
    thread: "t",
    source: "mail#2",
    reply: true,
    sender: receipt.recipient,
    at: "2026-12-23T00:00:00Z",
    status: "阻塞",
  };
  for (const change of [
    { ...receipt, due: "2026-12-20" },
    { ...receipt, recipient: "b@example.org" },
  ]) {
    assert.deepEqual(plan({ values, receipts: [change], events: [reply] }).writes, []);
  }
  const result = plan({ values, receipts: [receipt], events: [reply] });
  assert.equal(result.writes.length, 1);
  const readback = values.map((row) => row.slice());
  readback[1] = result.writes[0].values[0].map((c, i) => (c === null ? values[1][i] : c.slice(1)));
  assert.deepEqual(plan({ values: readback, receipts: [receipt], events: [reply] }).writes, []);
});

test("block dispatch on uncertain delivery, stale readback or a moved row", () => {
  const input = {
    values,
    events: [{ ...base, at: "2026-12-24T09:00:00Z", status: "阻塞" }],
    followUp: [base.id],
  };
  const pending = plan({ ...input, readback: values });
  assert.equal(pending.verified, false);
  assert.deepEqual(pending.drafts, []);
  assert.deepEqual(pending.writes, []);
  const sheet = values.map((row) => row.slice());
  sheet[1] = plan(input).writes[0].values[0].map((c, i) =>
    c === null ? values[1][i] : c.slice(1),
  );
  const done = plan({ ...input, readback: sheet });
  assert.equal(done.verified, true);
  assert.equal(done.drafts.length, 1);
  assert.deepEqual(
    plan({
      ...input,
      readback: sheet,
      receipts: [{ id: base.id, due: base.due, owner: "A", status: "unknown" }],
    }).drafts,
    [],
  );
  assert.equal(plan({ ...input, readback: [sheet[0], sheet[2], sheet[1]] }).verified, false);
});

test("guard new and existing rows using the original snapshot, skipping unchanged cells", () => {
  assert.deepEqual(first.writes[1].expectedValues, []);
  const change = plan({ values, events: [{ ...base, at: "2026-12-24T09:00:00Z", status: "阻塞" }] })
    .writes[0];
  assert.deepEqual(change.expectedValues, [values[1]]);
  assert.equal(change.values[0][0], null);
  assert.equal(change.values[0][5], "'阻塞");
});

test("sync never appends a missing update or overwrites a delivery after a sort", () => {
  const sheet = [
    ...values,
    ...["3", "4"].map((n) =>
      values[1].map((v, i) => (i === 0 ? "repo#" + n : i === 1 ? "Task " + n : v)),
    ),
  ];
  const update = { ...base, at: "2026-12-24T08:00:00Z", status: "阻塞" };
  const missing = { ...update, id: "missing", title: "Renamed" };
  assert.throws(() => plan({ events: [{ ...missing, updateOnly: true }] }), /Missing tracker/);
  const blocked = plan({ values: sheet, events: [missing] });
  assert.deepEqual(blocked.writes, []);
  assert.match(blocked.review[0].reason, /标识/);
  assert.equal(plan({ values: sheet, events: [{ ...missing, create: true }] }).writes.length, 1);
  const sorted = [sheet[0], sheet[2], sheet[3], sheet[4], sheet[1]];
  const result = plan({ values: sorted, events: [update] });
  assert.deepEqual(
    result.writes.map((w) => w.range),
    ["A5:K5"],
  );
  const copy = structuredClone(sorted);
  const apply = (w) =>
    w.values[0].forEach((cell, i) => {
      if (cell !== null) {
        copy[4][i] = cell.slice(1);
      }
    });
  apply(result.writes[0]);
  const [undo] = result.restore;
  assert.deepEqual(undo.expectedValues, [copy[4]]);
  assert.equal(undo.values[0][0], null);
  apply(undo);
  assert.deepEqual(copy, sorted);
});
test("reject a mismatched field mapping and preserve delivery details in the first plan", () => {
  const bad = structuredClone(values);
  bad[0][3] = "Other";
  assert.throws(() => plan({ values: bad, events: [base] }), /layout/);
  assert.throws(
    () => plan({ values: [...values, [...values[1], "", "", "custom"]], events: [] }),
    /layout/,
  );
  const events = [
    { ...base, owner: "B", priority: "P2", due: "2026-12-25" },
    { ...base, id: "a", title: "Another" },
  ];
  const result = plan({ events });
  assert.deepEqual(
    result.deliveries.map((x) => [x.owner, x.due, x.tasks.map((t) => t.id)]),
    [
      ["A", base.due, ["a"]],
      ["B", "2026-12-25", [base.id]],
    ],
  );
  assert.match(result.summary, /P1/);
  assert.deepEqual(plan({ events: events.toReversed() }).deliveries, result.deliveries);
});

test("prepare one personal action with its actual deadline; never assign helpers or other owners", () => {
  const deadline = "2026-12-24T18:00:00+08:00";
  const own = { ...base, title: "办公任务全链路复验", owner: "Sia", due: deadline };
  const other = { ...own, owner: "Amelia", title: "其他复验", id: "other" };
  const input = { events: [own, other], workbenchOwner: "Sia" };
  assert.equal(plan(input).workbench.length, 1);
  const sparse = { ...own, status: undefined, priority: undefined, next: undefined };
  assert.equal(plan({ ...input, events: [sparse] }).workbench[0].goal.text, own.title);
  const [draft] = plan(input).workbench;
  assert.equal(draft.goal.deadline, deadline);
  assert.equal(draft.title, own.title);
  assert.equal(draft.entities.sourceId, base.id);
  assert.deepEqual(plan({ ...input, workbenchOwner: "Louis" }).workbench, []);
  assert.deepEqual(plan({ ...input, readback: [] }).workbench, []);
  const shared = { ...input, events: [{ ...own, owner: "Sia 本人；Louis 协调修复" }] };
  assert.equal(plan(shared).workbench[0].goal.deadline, deadline);
  assert.deepEqual(plan({ ...shared, workbenchOwner: "Louis" }).workbench, []);
  assert.deepEqual(plan({ ...shared, workbenchOwner: "Si" }).workbench, []);
  assert.equal(
    plan({ ...input, events: [base], workbenchOwner: "A" }).workbench[0].goal.deadline,
    undefined,
  );
  assert.deepEqual(
    plan({ ...input, events: [{ ...own, status: "已完成", evidence: "test" }] }).workbench,
    [],
  );
});

test("the weekly report keeps earlier arrangements with sources without rolling back newer progress", () => {
  const earlier = {
    id: base.id,
    at: "2026-12-20T08:00:00Z",
    next: "核对交付清单",
    source: "meeting/1",
  };
  const update = { id: base.id, at: "2026-12-22T08:00:00Z", status: "进行中", source: "mail/3" };
  const result = plan({ values, events: [update, earlier, earlier] });
  assert.equal(result.weekly[0].next, base.next);
  assert.match(result.summary, /核对交付清单.*meeting\/1/);
  assert.equal(result.summary.match(/meeting\/1/g).length, 1);
  assert.match(result.summary, /mail\/3/);
  assert.match(result.summary, /repo#2/);
  assert.deepEqual(result.writes, plan({ values, events: [update] }).writes);
  assert.deepEqual(plan({ values, events: [earlier] }).writes, []);
  assert.doesNotMatch(
    plan({ values, events: [{ ...earlier, reply: true }] }).summary,
    /meeting\/1/,
  );
  const fresh = plan({
    events: [
      { ...base, next: "核对交付清单" },
      { ...update, next: "复验" },
    ],
  });
  assert.match(fresh.summary, /核对交付清单.*github#1/);
  assert.equal(fresh.weekly[0].next, "复验");
});

test("coverage distinguishes partial, denied and unsearched channels from checked sources", () => {
  const result = plan({
    events: [],
    channels: {
      mail: { status: "partial", range: "12/22", gap: "12/21 未读", impact: "可能漏掉排期" },
      github: "checked",
      slack: { status: "denied", gap: "无权限" },
      tickets: { status: "checked", range: "12/20-12/22" },
    },
  });
  assert.deepEqual(result.missingChannels, ["mail", "fireflies", "wechat", "slack"]);
  assert.match(result.summary, /mail.*12\/22.*12\/21 未读.*可能漏掉排期/);
  assert.match(result.summary, /slack.*无权限/);
  assert.match(result.summary, /tickets.*12\/20-12\/22/);
  assert.match(result.summary, /未检索不代表没有记录/);
  assert.deepEqual(
    plan({
      events: [],
      channels: { mail: "checked", github: "checked", fireflies: "checked", wechat: "checked" },
    }).missingChannels,
    [],
  );
});

test("bind the exact personal owner with optional spacing and keep the action when metadata is missing", () => {
  const event = {
    ...base,
    title: "办公任务全链路复验",
    owner: "Reviewer本人；Helper 协调修复",
    priority: undefined,
    status: undefined,
    due: "2026-12-24T18:00:00+08:00",
  };
  const input = { events: [event], workbenchOwner: "Reviewer" };
  const result = plan(input);
  assert.equal(result.workbench.length, 1);
  assert.equal(result.workbench[0].goal.deadline, event.due);
  assert.deepEqual(plan({ ...input, workbenchOwner: "Helper" }).workbench, []);
  assert.deepEqual(plan({ ...input, workbenchOwner: "Rev" }).workbench, []);
  assert.deepEqual(
    plan({ ...input, events: [{ ...event, owner: "Reviewer本人代理" }] }).workbench,
    [],
  );
  assert.equal(result.weekly[0].status, "待核");
  assert.match(result.deliveries[0].tasks[0].next, /verify/);
  assert.match(result.summary, /verify.*缺少字段/);
  assert.deepEqual(plan(input), result);
});

test("a matching partial board does not certify the requested weekly assignments", () => {
  const scope = {
    assignments: [
      { id: base.id, owner: "A", due: base.due },
      { id: "repo#3", owner: "B", due: base.due },
    ],
    channels: ["github"],
  };
  const input = {
    values,
    readback: values,
    events: [base],
    channels: { github: "checked" },
    scope,
    workbenchOwner: "A",
    followUp: [base.id],
  };
  const result = plan(input);
  assert.equal(result.readbackVerified, true);
  assert.equal(result.verified, false);
  assert.equal(result.completion, "partial");
  assert.match(result.summary, /^周计划未完整核验，已匹配 1\/2/);
  assert.deepEqual(result.drafts, []);
  assert.deepEqual(result.workbench, []);
  assert.deepEqual(result.missingAssignments, [scope.assignments[1]]);
  assert.equal(
    plan({ ...input, scope: { ...scope, members: ["A"], assignments: [scope.assignments[0]] } })
      .completion,
    "verified",
  );
  assert.equal(plan({ ...input, channels: { github: "partial" } }).completion, "partial");
  assert.equal(plan({ ...input, scope: undefined }).completion, "unconfirmed");
});

test("a two-person daily update cannot certify a seven-person weekly roster", () => {
  const events = [
    base,
    { ...base, id: "repo#2", owner: "B", title: "second task", source: "github#2" },
  ];
  const sheet = plan({ events }).writes.map((write) =>
    write.values[0].map((value) => value.slice(1)),
  );
  const input = { events, values: sheet, readback: sheet, channels: { github: "checked" } };
  const assignments = events.map(({ id, owner, due }) => ({ id, owner, due }));
  const scope = { members: ["A", "B", "C", "D", "E", "F", "G"], assignments, channels: ["github"] };
  const partial = plan({ ...input, scope });
  assert.equal(partial.readbackVerified, true);
  assert.equal(partial.completion, "partial");
  assert.deepEqual(partial.missingMembers, ["C", "D", "E", "F", "G"]);
  assert.match(partial.summary, /2\/7/);
  for (const members of [undefined, []]) {
    const unknown = plan({ ...input, scope: { ...scope, members } });
    assert.equal(unknown.completion, "unconfirmed");
    assert.equal(unknown.verified, false);
  }
  const both = { ...scope, members: ["A", "B"] };
  assert.equal(plan({ ...input, scope: both }).completion, "verified");
  for (const change of [
    { title: "new task" },
    { next: "new action" },
    { status: "已完成" },
    { evidence: "new report" },
    { source: "new weekly issue" },
  ]) {
    const changed = [{ ...assignments[0], ...change }, assignments[1]];
    assert.equal(
      plan({ ...input, scope: { ...both, assignments: changed } }).completion,
      "partial",
    );
  }
});
