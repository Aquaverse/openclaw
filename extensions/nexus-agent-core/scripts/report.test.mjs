import assert from "node:assert/strict";
import { test } from "node:test";
import { report, html, csv } from "../skills/operations-report/report.mjs";
import { visiblePosts } from "../skills/operations-report/visible-posts.mjs";
import { weekly } from "../skills/operations-report/weekly.mjs";
const date = "2026-12-20";
const accounts = ["a", "b", "c", "d"].map((handle) => ({
  handle,
  coverage: handle === "c" ? "403" : "complete",
  off: handle === "d",
}));
const post = (name, i, type, views) => ({
  handle: name,
  url: "https://x.com/" + name + "/status/" + i,
  at: "2026-12-19T16:00:00Z",
  capturedAt: "2026-12-20T08:00:00Z",
  type,
  views,
});
test("per-account thresholds, separate shortfalls and unknown coverage", () => {
  const posts = [
    ...["original", "original", "quote", "comment", "comment", "comment", "comment"].map(
      (type, i) => post("a", i, type, i < 4 ? 100 : 99),
    ),
    ...["original", "quote", "comment", "comment", "reply"].map((type, i) =>
      post("b", 10 + i, type, i === 0 ? 301 : 0),
    ),
  ];
  const { summary, detail } = report({
    date,
    accounts,
    posts: [...posts, { ...posts[0], url: posts[0].url + "?s=1" }],
  });
  assert.equal(detail.length, 12);
  assert.deepEqual(
    summary.map((x) => [x.publish, x.comment, x.viewsPassed, x.ownPosts, x.status]),
    [
      [3, 4, 4, 7, "达标"],
      [2, 2, 1, 5, "有缺口"],
      [null, null, null, null, "待核"],
      [0, 0, 0, 0, "休班"],
    ],
  );
  assert.equal(summary[1].publishGap, 1);
  assert.equal(summary[1].commentGap, 1);
  assert.equal(detail[0].featured, false);
  assert.equal(detail[7].featured, true);
});
test("rejects foreign posts, dates, formula injection and unsupported attribution", () => {
  const p = post("a", 5, "original", 300);
  const result = report({
    date,
    accounts,
    posts: [
      { ...p, text: '=1,"中文"\n<script>' },
      { ...p, handle: "b" },
      { ...p, at: "2026-12-20T16:00:00Z" },
    ],
    funnel: [
      { landing: 200, signup: 40, wallet: 20 },
      { landing: 240, signup: 24, wallet: 6 },
    ],
  });
  assert.equal(result.review.length, 2);
  assert.equal(result.detail[0].featured, false);
  assert.deepEqual(
    result.conversion.map((x) => [x.signupPercent, x.walletPercent, x.attribution]),
    [
      [20, 50, "来源待核"],
      [10, 25, "来源待核"],
    ],
  );
  assert.ok(csv(result.detail).includes(`'=1,""中文""`));
  assert.ok(!html(result).includes("<script>"));
});

test("ambiguous owners and unverifiable observations never create staff gaps", () => {
  const { summary } = report({
    date,
    accounts,
    posts: [post("a", 1, "original", 200), post("b", 1, "original", 200)],
  });
  assert.deepEqual(
    summary.slice(0, 2).map((a) => a.status),
    ["待核", "待核"],
  );
  assert.equal(
    report({ date, accounts, posts: [{ ...post("a", 1, "reply", 1), capturedAt: null }] })
      .summary[0].publishGap,
    null,
  );
});

test("capture only the profile's visible cards without guessing rounded metrics", (t) => {
  const card = (name) => ({
    querySelector(selector) {
      if (selector.startsWith("time")) {
        return {
          dateTime: "2026-12-20T08:00:00Z",
          closest: () => ({ getAttribute: () => "/" + name + "/status/123" }),
        };
      }
      if (selector.includes("analytics")) {
        return { textContent: "1.3K" };
      }
      if (selector.includes("like")) {
        return { textContent: "1,234" };
      }
    },
  });
  globalThis.location = new URL("https://x.com/example/with_replies");
  globalThis.document = { querySelectorAll: () => [card("example"), card("other")] };
  t.after(() => {
    delete globalThis.location;
    delete globalThis.document;
  });
  const result = visiblePosts();
  assert.equal(result.coverage, "partial");
  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0].likes, 1234);
  assert.equal(result.cards[0].views, null);
});
test("only the local editor allows changes; analysis is escaped", () => {
  const r = report({ date, accounts, posts: [], analysis: "<img src=x>" });
  assert.ok(html(r, true).includes("reviewed-report.html"));
  assert.ok(!html(r).includes("<script"));
  assert.ok(html(r, true).includes("&lt;img"));
});
test("weekly totals cannot cancel daily gaps, missing days, or another account", () => {
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: "2026-12-" + (14 + i),
    summary: [
      {
        handle: "a",
        status: i === 0 ? "有缺口" : "达标",
        publish: i === 0 ? 2 : 4,
        comment: 3,
        ownPosts: 7,
        viewsPassed: 5,
        previousFollowers: 100,
        previousAt: "2026-12-" + (13 + i) + "T08:00:00Z",
        snapshotAt: "2026-12-" + (14 + i) + "T08:00:00Z",
        followers: 150,
        change: 1,
      },
    ],
  }));
  assert.equal(weekly(days)[0].growth, 50);
  assert.equal(weekly(days)[0].status, "有缺口");
  assert.equal(weekly(days.slice(1))[0].status, "待核");
  assert.throws(() => weekly([...days, days[0]]));
  days[6].summary[0].snapshotAt = "2026-12-20T09:00:00Z";
  assert.equal(weekly(days)[0].growth, null);
});
test("three external actions yield one responsive relationship and no internal credits", () => {
  const action = {
    handle: "a",
    target: "visitor",
    targetFollowers: 8000,
    related: true,
    at: "2026-12-20T08:00:00Z",
    targetUrl: "https://x.com/visitor/status/22",
    responseUrl: "https://x.com/visitor/status/25",
  };
  const actions = ["like", "share", "bookmark"].map((kind) => Object.assign({}, action, { kind }));
  const { relations } = report({
    date,
    accounts,
    posts: [],
    interactions: [
      ...actions,
      action,
      { ...action, target: "b", targetUrl: "https://x.com/b/status/33" },
      { ...action, targetFollowers: 20000, target: "big", targetUrl: "https://x.com/big/status/1" },
    ],
  });
  assert.equal(relations.length, 1);
  assert.equal(relations[0].actions, 3);
  assert.equal(relations[0].responseUrl, action.responseUrl);
});
test("link an existing report, draft once per new symptom, and require a real search", () => {
  const wallet = { project: "example", step: "wallet", symptom: "连接转圈", source: "feedback#1" };
  const signup = {
    project: "example",
    step: "signup",
    symptom: "收不到邮件",
    source: "feedback#2",
    owner: "QA",
    priority: "P1",
  };
  const input = {
    date,
    accounts,
    posts: [],
    feedback: [wallet, signup, { ...signup, source: "feedback#3" }],
  };
  const result = report({
    ...input,
    checkedProjects: ["example"],
    issues: [{ ...wallet, id: "T-33", state: "open" }],
  });
  assert.equal(result.tracking.length, 2);
  assert.equal(result.tracking[0].issue, "T-33");
  assert.equal(result.tracking[1].status, "草稿");
  assert.equal(result.tracking[1].owner, "QA");
  assert.ok(result.tracking[1].source.includes("feedback#3"));
  assert.equal(report(input).tracking[1].status, "未核对现有问题");
});

test("reconcile X profile pages by original roster and retry only incomplete accounts", () => {
  const roster = [{ handle: "a" }, { handle: "b" }];
  const page = {
    date,
    handle: "a",
    source: "https://x.com/a",
    coverage: "complete",
    cards: [post("a", 1, "original", 101)],
  };
  const input = {
    date,
    accounts: roster,
    posts: [],
    captures: [
      page,
      { ...page, source: "https://x.com/a/with_replies" },
      { date, handle: "b", source: "https://x.com/b", coverage: "403", cards: [] },
    ],
  };
  const result = report(input);
  assert.equal(result.detail.length, 1);
  assert.equal(result.summary[0].coverage, "complete");
  assert.match(html(result), /访问受限（403）/);
  assert.match(html(report({ ...input, captures: [page] })), /部分采集/);
  assert.equal(result.retry[0].coverage, "403");
  assert.equal(result.summary[1].publishGap, null);
  assert.deepEqual(
    result.retry.map((x) => x.handle),
    ["b"],
  );
  const changed = report({
    ...input,
    captures: [{ ...page, handle: "redacted" }, input.captures[1]],
  });
  assert.equal(changed.summary[0].publishGap, null);
  assert.ok(changed.review.length);
  const altered = report({
    date,
    accounts: [{ handle: "altered", coverage: "complete", source: "https://x.com/a" }],
    posts: [],
  });
  assert.equal(altered.summary[0].publishGap, null);
});

test("bounded visible X scan preserves earlier cards and never assumes a complete day", async (t) => {
  const old = globalThis.location;
  let page = 0;
  let reads = 0;
  globalThis.location = new URL("https://x.com/example");
  globalThis.document = {
    querySelectorAll: () => [
      {
        querySelector(selector) {
          if (selector.includes("analytics") && page === 0 && ++reads > 1) {
            return { textContent: "123" };
          }
          if (selector.startsWith("time")) {
            return {
              dateTime: "2026-12-20T08:00:00Z",
              closest: () => ({ getAttribute: () => "/example/status/" + page }),
            };
          }
        },
      },
    ],
  };
  globalThis.window = {
    innerHeight: 900,
    scrollBy() {
      page++;
    },
  };
  t.after(() => {
    if (old) {
      globalThis.location = old;
    } else {
      delete globalThis.location;
    }
    delete globalThis.document;
    delete globalThis.window;
  });
  const scan = await visiblePosts({ date, expectedHandle: "@example", pages: 2 });
  assert.equal(scan.cards.length, 2);
  assert.equal(scan.cards[0].views, 123);
  assert.equal(scan.cards[1].views, null);
  assert.equal(scan.date, date);
  assert.equal(scan.coverage, "partial");
  assert.throws(() => visiblePosts({ date, expectedHandle: "other" }), /profile/);
});

test("missing views queue the original post and suspend KPI until an exact reading arrives", () => {
  const card = post("a", 42, "original", null);
  const input = { date, accounts: accounts.slice(0, 1), posts: [card] };
  const result = report(input);
  assert.equal(result.summary[0].status, "待核");
  assert.equal(result.summary[0].publishGap, null);
  assert.ok(result.retry[0].action.includes(card.url));
  const filled = report({ ...input, posts: [card, { ...card, views: 0 }] });
  assert.equal(filled.summary[0].views, 0);
  assert.deepEqual(filled.retry, []);
});

test("report both denied pages separately and retain verified posts without inventing zero activity", () => {
  const base = { handle: "a", date, source: "https://x.com/a", coverage: "403", cards: [] };
  const denied = { ...base, source: base.source + "/with_replies", coverage: "login" };
  const input = { date, accounts: [{ handle: "a" }], captures: [base, denied] };
  const result = report(input);
  assert.equal(result.summary[0].publish, null);
  assert.equal(result.retry[0].date, date);
  assert.match(result.retry[0].reason, /403/);
  assert.match(result.retry[0].reason, /登录/);
  assert.ok(result.retry[0].source.includes(denied.source));
  const partial = report({
    ...input,
    captures: [
      base,
      denied,
      { ...base, coverage: "complete", cards: [post("a", 82, "original", 0)] },
    ],
  });
  assert.equal(partial.detail[0].url, "https://x.com/a/status/82");
  assert.equal(partial.retry[0].coverage, "login");
  assert.equal(partial.summary[0].publishGap, null);
});
test("keep historical follower counts out of today's totals and retain their date", () => {
  const prior = {
    handle: "a",
    coverage: "complete",
    followers: 120,
    snapshotAt: "2026-12-19T10:00:00Z",
  };
  const result = report({ accounts: [prior], date });
  assert.equal(result.summary[0].followers, null);
  assert.equal(result.summary[0].snapshotAt, prior.snapshotAt);
  assert.ok(result.review.some((r) => r.reason.includes("120")));
  assert.equal(
    report({ date, accounts: [{ ...prior, followers: 0, snapshotAt: "2026-12-19T16:00:00Z" }] })
      .summary[0].followers,
    0,
  );
});
test("carry the entire metric dictionary and separate release evidence from merged code", () => {
  const metrics = Array.from({ length: 34 }, (_, i) => ({
    name: "metric-" + i,
    definition: "daily count",
    period: date,
    source: "analytics",
    value: i === 0 ? 0 : null,
    reason: "权限不足",
    impact: "缺少归因",
    alternative: "待导出",
  }));
  const change = {
    version: "2",
    baseline: "1",
    actual: "Login",
    source: "https://example.org/commit/1",
  };
  const released = {
    ...change,
    releaseUrl: "https://example.org/releases/2",
    pageEvidence: "capture.png",
    testedVersion: "2",
    verified: true,
  };
  const result = report({
    date,
    accounts: [],
    metrics,
    changes: [
      { ...change, published: false },
      change,
      { ...released, testedVersion: "1" },
      released,
    ],
  });
  assert.equal(result.metrics.length, 34);
  assert.equal(result.metrics[0].value, 0);
  assert.equal(result.metrics[1].value, null);
  assert.equal(result.metrics[1].alternative, "待导出");
  assert.deepEqual(
    result.changes.map((c) => c.status),
    ["未发布", "证据不足", "证据不足", "已核实"],
  );
  assert.match(html(result), /metric-33/);
  assert.match(html(result), /capture.png/);
  assert.match(csv(result.metrics), /权限不足/);
});

test("keep unknown metric explanations actionable and retain supplied access failures", () => {
  const metric = { name: "Signups", definition: "new users", period: date, source: "portal" };
  const result = report({
    date,
    accounts: [],
    metrics: [
      { ...metric, reason: " ", impact: "\t", alternative: " " },
      { ...metric, source: "", reason: "授权已过期", value: 0 },
      { ...metric, value: 0 },
    ],
  });
  assert.equal(result.metrics[0].reason, "未取得数据");
  assert.equal(result.metrics[0].impact, "无法核算该指标");
  assert.equal(result.metrics[0].alternative, "请提供同周期授权导出");
  assert.match(result.metrics[1].reason, /授权已过期/);
  assert.equal(result.metrics[1].value, null);
  assert.equal(result.metrics[2].value, 0);
});

test("reject invalid release and change links even when page evidence matches", () => {
  const change = {
    baseline: "1",
    version: "2",
    testedVersion: "2",
    actual: "Login",
    pageEvidence: "page",
    verified: true,
    source: "https://example.org/change",
    releaseUrl: "https://example.org/release",
  };
  const { changes } = report({
    date,
    accounts: [],
    changes: [
      change,
      { ...change, source: "https://#" },
      { ...change, releaseUrl: "https://example.org:bad/2" },
      { ...change, published: false },
    ],
  });
  assert.deepEqual(
    changes.map((c) => c.status),
    ["已核实", "证据不足", "证据不足", "未发布"],
  );
});

test("keep mixed review columns aligned and merge exact counts only within one observation", () => {
  const p = { ...post("a", 1, "original", null), likes: 0 };
  const input = {
    date,
    accounts: [
      {
        ...accounts[0],
        followers: 20,
        snapshotAt: "2026-12-18T00:00:00Z",
        source: "https://x.com/a",
      },
    ],
    posts: [p, { ...p, likes: null, views: 45, replies: 3 }, { ...p, url: "invalid" }],
  };
  const result = report(input);
  assert.equal(result.detail.length, 1);
  assert.equal(result.detail[0].replies, 3);
  assert.equal(result.detail[0].likes, 0);
  assert.equal(result.detail[0].views, 45);
  assert.match(csv(result.review), /"https:\/\/x.com\/a","a","粉丝数/);
  for (const editable of [true, false]) {
    assert.ok(html(result, editable).includes("<td>https://x.com/a</td><td>a</td><td>粉丝数"));
  }
  const later = report({
    ...input,
    posts: [p, { ...p, likes: null, capturedAt: "2026-12-20T09:00:00Z" }],
  });
  assert.equal(later.detail[0].likes, null);
});

test("retain tab-specific time gaps and alternative evidence without upgrading partial coverage", () => {
  const base = {
    handle: "a",
    date,
    source: "https://x.com/a",
    coverage: 403,
    gap: "08:00–10:00",
    alternative: "授权导出 A",
  };
  const result = report({
    date,
    accounts: [accounts[0]],
    captures: [
      base,
      {
        ...base,
        source: base.source + "/with_replies",
        coverage: "partial",
        gap: "15:00–17:00",
        alternative: "授权导出 B",
      },
    ],
  });
  assert.equal(result.summary[0].publish, null);
  assert.match(result.retry[0].reason, /帖子.*403.*08:00–10:00.*授权导出 A/);
  assert.match(result.retry[0].reason, /回复.*15:00–17:00.*授权导出 B/);
  assert.match(result.retry[0].action, /权限/);
});

test("conflicting readings at the same instant cannot score in either order", () => {
  const low = post("a", 2, "original", 20);
  const high = { ...low, views: 500, likes: 9 };
  for (const posts of [
    [low, high, low],
    [high, low, high],
  ]) {
    const output = report({ date, accounts: [accounts[0]], posts });
    assert.equal(output.detail[0].views, null);
    assert.equal(output.detail[0].likes, 9);
    assert.equal(output.summary[0].coverage, "review");
    assert.equal(output.summary[0].viewsPercent, null);
    assert.ok(output.review.some((r) => r.reason.includes("冲突")));
  }
});
