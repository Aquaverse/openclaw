import assert from "node:assert/strict";
import { test } from "node:test";
import { report, html } from "../skills/operations-report/report.mjs";
import { weekly } from "../skills/operations-report/weekly.mjs";

const date = "2026-12-20";
test("eight transitions use linked cohorts and withhold incomplete or unverified attribution", () => {
  const stage = {
    step: "landing → signup",
    period: date,
    source: "export",
    channel: "X",
    dedup: "anonymous person",
    linkage: "same campaign and ordered timestamps",
    verified: true,
    entrants: ["private-a", "private-a", "private-b"],
    converted: ["private-a", "private-a", "outside"],
  };
  const stages = [
    stage,
    { ...stage, linkage: "" },
    { ...stage, verified: false, reason: "403" },
    { ...stage, converted: [] },
    { ...stage, entrants: [] },
    { ...stage, converted: null },
    { ...stage, entrants: [""] },
    { ...stage, channel: "" },
  ].map((s, i) => Object.assign({}, s, { step: s.step + i }));
  const result = report({ date, accounts: [], funnelSteps: stages });
  assert.equal(result.steps.length, 8);
  assert.deepEqual(
    result.steps.map((x) => x.conversionPercent),
    [50, null, null, 0, null, null, null, null],
  );
  assert.equal(result.steps[0].entrants, 2);
  assert.equal(result.steps[0].lost, 1);
  assert.match(result.steps[2].reason, /403/);
  assert.ok(result.steps[1].alternative && result.steps[1].impact);
  assert.doesNotMatch(JSON.stringify(result), /private-a/);
  assert.match(html(result), /landing → signup0/);
});

test("staff gaps do not cancel across handles, dates or owners", () => {
  const accounts = ["a", "b", "c", "d", "brand"].map((handle) => ({
    handle,
    owner: "team",
    coverage: handle === "c" ? "403" : "complete",
    off: handle === "d",
    group: handle === "brand" ? "official" : "matrix",
  }));
  const posts = ["a", "b"].flatMap((handle, i) =>
    (i
      ? ["original", "quote", "comment", "comment", "reply"]
      : ["original", "original", "quote", "comment", "comment", "comment", "comment"]
    ).map((type, j) => ({
      type,
      handle,
      url: "https://x.com/" + handle + "/status/" + (10 * i + j),
      at: date + "T00:00:00Z",
      capturedAt: date + "T05:00:00Z",
      views: j < (i ? 1 : 4) ? 100 : 99,
    })),
  );
  const result = report({
    date,
    accounts,
    posts: [...posts, posts[0], { ...posts[0], at: "2026-12-18T00:00:00Z" }],
  });
  assert.deepEqual(
    result.summary.map((x) => [x.publish, x.comment, x.viewsPercentGap, x.status]),
    [
      [3, 4, 0, "达标"],
      [2, 2, 30, "有缺口"],
      [null, null, null, "待核"],
      [0, 0, null, "休班"],
      [0, 0, null, "官方单列"],
    ],
  );
  assert.equal(result.summary[0].evidence.split("\n").length, 7);
  assert.equal(result.summary[4].publishTarget, null);
  assert.equal(result.staff.length, 1);
  assert.equal(result.staff[0].commentGap, null);
  const {
    staff: [staff],
  } = report({ date, accounts: accounts.slice(0, 2), posts });
  assert.deepEqual(
    [
      staff.publishTarget,
      staff.publish,
      staff.publishGap,
      staff.commentTarget,
      staff.comment,
      staff.commentGap,
    ],
    [6, 5, 1, 6, 6, 1],
  );
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: "2026-12-" + (14 + i),
    summary: [
      {
        ...result.summary[0],
        previousAt: "2026-12-" + (13 + i) + "T00:00:00Z",
        snapshotAt: "2026-12-" + (14 + i) + "T00:00:00Z",
        previousFollowers: 100,
        followers: 110,
        change: 10,
      },
    ],
  }));
  assert.equal(weekly(days)[0].growthGap, 40);
  days[0].summary[0].owner = "other";
  assert.equal(weekly(days)[0].status, "待核");
});

test("keep access reasons and refuse to collapse unknown or denied observations into zero", () => {
  const account = { handle: "a", coverage: "complete", owner: "operator" };
  const source = "https://x.com/a";
  const denied = report({
    date,
    accounts: [account],
    captures: [
      { date, handle: "a", source, coverage: 403, reason: "insufficient scope" },
      { date, handle: "a", source: source + "/with_replies", coverage: "login" },
    ],
  });
  assert.match(denied.retry[0].reason, /insufficient scope/);
  assert.equal(denied.staff[0].publish, null);
  assert.equal(denied.summary[0].comment, null);
  const incomplete = report({
    date,
    accounts: [account],
    captures: [
      { date, handle: "a", source, coverage: "complete" },
      { date, handle: "a", source: source + "/with_replies", coverage: "complete", cards: [] },
    ],
  });
  assert.equal(incomplete.summary[0].publish, null);
});
test("approved metric names surface missing, duplicate and out-of-period observations", () => {
  const metric = {
    name: "signup",
    definition: "people",
    period: date,
    source: "analytics",
    value: 0,
  };
  const dictionary = [
    metric,
    { ...metric, name: "active" },
    { ...metric, name: "return" },
    { ...metric, name: "paid" },
  ].map(({ name, definition, period }) => ({ name, definition, period }));
  const result = report({
    date,
    metricDictionary: dictionary,
    metrics: [
      metric,
      { ...metric, name: "active" },
      { ...metric, name: "active", value: 2 },
      { ...metric, name: "return", period: "2026-12-19" },
    ],
  });
  assert.deepEqual(
    result.metrics.map((m) => m.value),
    [0, null, null, null],
  );
  assert.match(result.metrics[1].reason, /重复/);
  assert.match(result.metrics[2].reason, /周期/);
  assert.match(result.metrics[3].reason, /未提供/);
});

test("check roster completeness and use the requested period for repeated metric names", () => {
  const metric = {
    name: "active",
    definition: "users",
    period: date,
    source: "dashboard",
    value: 1,
  };
  const yesterday = { ...metric, period: "2026-12-19", value: 2 };
  const input = {
    date,
    accounts: [{ owner: "one", handle: "a", coverage: "complete" }],
    metrics: [metric, yesterday],
    metricDictionary: [yesterday, metric],
  };
  const result = report(input);
  assert.equal(result.staff[0].status, "待核");
  assert.equal(report({ ...input, targets: { accounts: 1 } }).staff[0].status, "有缺口");
  assert.deepEqual(
    result.metrics.map((m) => m.value),
    [2, 1],
  );
});
