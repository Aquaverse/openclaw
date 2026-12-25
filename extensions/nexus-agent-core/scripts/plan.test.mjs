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
