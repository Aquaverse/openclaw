// Local evidence processing only. The caller supplies authorized observations.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { collectPages, handle } from "./coverage.mjs";
import { transition, staffTotals } from "./evidence.mjs";
import { trackFeedback, metricEvidence, releaseEvidence } from "./tracking.mjs";
import { weekly } from "./weekly.mjs";
function localDay(stamp) {
  if (!/(?:Z|[+-]\d\d:\d\d)$/.test(stamp) || !Number.isFinite(Date.parse(stamp))) {
    return "";
  }
  return new Date(Date.parse(stamp) + 8 * 3600000).toISOString().slice(0, 10);
}
const number = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
function rate(n, d) {
  return n === null || !d ? null : Math.round((10000 * n) / d) / 100;
}
export function report({
  feedback,
  issues,
  checkedProjects,
  date,
  accounts = [],
  posts = [],
  captures,
  targets = {},
  funnel = [],
  funnelSteps = [],
  metrics = [],
  metricDictionary,
  changes = [],
  interactions = [],
  analysis = "",
}) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || localDay(date + "T00:00:00Z") !== date) {
    throw new Error("Invalid report date");
  }
  const byHandle = new Map(),
    review = [],
    summary = [],
    detail = [];
  for (const account of accounts) {
    const name = handle(account.handle);
    if (!/^[a-z0-9_]{1,15}$/.test(name) || byHandle.has(name)) {
      throw new Error("Invalid or duplicate account: " + name);
    }
    byHandle.set(name, account);
  }
  const disputedCounters = new Map();
  const records = new Map(),
    conflicts = new Set();
  const captured = collectPages(byHandle, captures, date, localDay, review);
  const outsideDay = [];
  for (const p of [...posts, ...captured]) {
    const match =
      /^https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([a-z0-9_]{1,15})\/status\/(\d+)\/?(?:[?#].*)?$/i.exec(
        p.url,
      );
    const name = handle(p.handle);
    if (
      byHandle.has(name) &&
      match &&
      handle(match[1]) === name &&
      localDay(p.at) &&
      localDay(p.at) !== date
    ) {
      const excluded = { url: p.url, handle: name, reason: "非报告日，已排除" };
      outsideDay.push(excluded);
      continue;
    }
    if (
      !byHandle.has(name) ||
      !match ||
      handle(match[1]) !== name ||
      localDay(p.at) !== date ||
      !["original", "quote", "comment", "reply", "repost"].includes(p.type)
    ) {
      review.push({ url: p.url, handle: name, reason: "归属、日期、类型或直链待核" });
      continue;
    }
    if (!localDay(p.capturedAt) || Date.parse(p.capturedAt) < Date.parse(p.at)) {
      review.push({ url: p.url, handle: name, reason: "采集时间待核" });
    }
    const id = match[2],
      old = records.get(id);
    if (old && (old.handle !== name || old.type !== p.type)) {
      if (old.handle !== name) {
        review.push({ url: old.url, handle: old.handle, reason: "同一帖子归属冲突" });
      }
      conflicts.add(id);
      review.push({ url: p.url, handle: name, reason: "同一帖子归属或类型冲突" });
      continue;
    }
    // Merge delayed counters only within the same observation, never across snapshots.
    if (old && p.type !== "repost" && Date.parse(p.capturedAt) === Date.parse(old.capturedAt)) {
      for (const key of ["views", "likes", "replies", "reposts", "quotes", "bookmarks", "shares"]) {
        const value = number(p[key]);
        if (value === null || disputedCounters.get(id)?.has(key)) {
          continue;
        }
        if (old[key] !== null && old[key] !== value) {
          const disputed = disputedCounters.get(id) ?? new Set();
          disputed.add(key);
          disputedCounters.set(id, disputed);
          old[key] = null;
        } else {
          old[key] = value;
        }
      }
      old.featured = old.views === null ? null : old.views > (p.type === "original" ? 300 : 100);
    }
    if (old && !(Date.parse(p.capturedAt) > Date.parse(old.capturedAt))) {
      continue;
    }
    const views = p.type === "repost" ? null : number(p.views);
    disputedCounters.delete(id);
    records.set(id, {
      handle: name,
      owner: byHandle.get(name).owner,
      at: p.at,
      type: p.type,
      url: "https://x.com/" + name + "/status/" + id,
      text: p.text,
      media: p.media,
      views,
      likes: p.type === "repost" ? null : number(p.likes),
      replies: p.type === "repost" ? null : number(p.replies),
      reposts: p.type === "repost" ? null : number(p.reposts),
      quotes: p.type === "repost" ? null : number(p.quotes),
      bookmarks: p.type === "repost" ? null : number(p.bookmarks),
      shares: p.type === "repost" ? null : number(p.shares),
      parent: p.parent,
      capturedAt: p.capturedAt,
      featured: views === null ? null : views > (p.type === "original" ? 300 : 100),
    });
  }
  const missingViews = new Map();
  for (const [id, p] of records) {
    if (!conflicts.has(id)) {
      detail.push(p);
      const disputed = disputedCounters.get(id);
      if (disputed) {
        review.push({
          url: p.url,
          handle: p.handle,
          reason: "同一采集时间的指标冲突：" + [...disputed].map((key) => labels[key]).join("、"),
        });
      }
      if (p.type !== "repost" && p.views === null) {
        review.push({ url: p.url, handle: p.handle, reason: "缺少浏览量，请补采原帖" });
        const urls = missingViews.get(p.handle) ?? [];
        urls.push(p.url);
        missingViews.set(p.handle, urls);
      }
    }
  }
  for (const [name, a] of byHandle) {
    const items = detail.filter((p) => p.handle === name);
    const own = items.filter((p) => p.type !== "repost");
    const known = own.filter((p) => p.views !== null);
    const publish = items.filter((p) => ["original", "quote"].includes(p.type)).length;
    const comment = items.filter((p) => p.type === "comment").length;
    const datedFollowers = localDay(a.snapshotAt) === date;
    if (number(a.followers) !== null && !datedFollowers) {
      review.push({
        url: a.source,
        handle: name,
        reason:
          "粉丝数 " +
          a.followers +
          " 的快照时间 " +
          (a.snapshotAt || "未知") +
          " 不属于已核实的报告日，请补采",
      });
    }
    const complete = a.coverage === "complete" && !review.some((r) => r.handle === name);
    const passed = known.filter((p) => p.views >= (number(targets.views) ?? 100)).length;
    const ratio = known.length === own.length && complete ? rate(passed, own.length) : null;
    const publishTarget = number(targets.publish) ?? 3,
      commentTarget = number(targets.comment) ?? 3,
      viewsTarget = number(targets.percent) ?? 50;
    const publishGap = Math.max(0, publishTarget - publish);
    const commentGap = Math.max(0, commentTarget - comment);
    const scheduled = !a.off && a.group !== "official";
    const assess = complete && scheduled;
    const comparable =
      number(a.followers) !== null &&
      number(a.previousFollowers) !== null &&
      datedFollowers &&
      localDay(a.previousAt) &&
      Date.parse(a.snapshotAt) - Date.parse(a.previousAt) === 86400000;
    summary.push({
      handle: name,
      group: a.group ?? "matrix",
      owner: a.owner,
      coverage: complete
        ? "complete"
        : a.coverage === "complete"
          ? "review"
          : (a.coverage ?? "unknown"),
      source: a.source,
      original: complete ? items.filter((x) => x.type === "original").length : null,
      quote: complete ? items.filter((x) => x.type === "quote").length : null,
      previousAt: comparable ? a.previousAt : null,
      snapshotAt: a.snapshotAt,
      previousFollowers: comparable ? a.previousFollowers : null,
      followers: datedFollowers ? number(a.followers) : null,
      change: comparable ? a.followers - a.previousFollowers : null,
      publish: complete || publish ? publish : null,
      comment: complete || comment ? comment : null,
      replies: complete ? items.filter((p) => p.type === "reply").length : null,
      reposts: complete ? items.length - own.length : null,
      publishTarget: scheduled ? publishTarget : null,
      commentTarget: scheduled ? commentTarget : null,
      viewsTarget: scheduled ? viewsTarget : null,
      viewsPercentGap:
        assess && ratio !== null
          ? Math.max(0, Math.round((viewsTarget - ratio) * 100) / 100)
          : null,
      evidence: own.map((p) => p.url).join("\n") || "—",
      publishGap: assess ? publishGap : null,
      commentGap: assess ? commentGap : null,
      views:
        known.length === own.length && complete ? known.reduce((sum, p) => sum + p.views, 0) : null,
      viewsPassed: known.length === own.length && complete ? passed : null,
      ownPosts: complete ? own.length : null,
      viewsPercent: ratio,
      status: a.off
        ? "休班"
        : !complete
          ? "待核"
          : a.group === "official"
            ? "官方单列"
            : publishGap || commentGap
              ? "有缺口"
              : ratio === null
                ? "待核"
                : ratio >= viewsTarget
                  ? "达标"
                  : "有缺口",
    });
  }
  const pairs = new Map();
  for (const event of interactions) {
    const name = handle(event.handle),
      target = handle(event.target);
    if (byHandle.has(target)) {
      continue;
    }
    const statusLink = (url) =>
      /^https:\/\/x\.com\/([a-z0-9_]{1,15})\/status\/\d+$/i.exec(url)?.[1].toLowerCase() === target;
    if (
      !byHandle.has(name) ||
      !statusLink(event.targetUrl) ||
      localDay(event.at) !== date ||
      number(event.targetFollowers) === null ||
      typeof event.related !== "boolean" ||
      !["like", "share", "bookmark", "comment", "follow"].includes(event.kind)
    ) {
      review.push({ url: event.targetUrl, handle: name, reason: "互动时间、来源或目标待核" });
      continue;
    }
    if (event.targetFollowers >= 10000 || !event.related) {
      continue;
    }
    const key = name + "/" + target;
    const pair = pairs.get(key) ?? { handle: name, target, events: new Map(), responseUrl: null };
    pair.events.set(event.kind + " " + event.targetUrl, event.at);
    if (statusLink(event.responseUrl) && event.responseUrl !== event.targetUrl) {
      pair.responseUrl = event.responseUrl;
    }
    pairs.set(key, pair);
  }
  const relations = [...pairs.values()].map(({ handle: name, target, events, responseUrl }) => ({
    handle: name,
    target,
    actions: events.size,
    responseUrl,
    source: [...events].map(([key, at]) => at + " " + key).join("\n"),
  }));
  const conversion = funnel.map((x) => ({
    date: x.date,
    source: x.source,
    views: number(x.views),
    landing: number(x.landing),
    active: number(x.active),
    retained: number(x.retained),
    signup: number(x.signup),
    wallet: number(x.wallet),
    signupPercent: rate(number(x.signup), number(x.landing)),
    walletPercent: rate(number(x.wallet), number(x.signup)),
    attribution: x.utm || "来源待核",
  }));
  return {
    date,
    summary,
    staff: staffTotals(summary, number(targets.accounts) ?? 5),
    steps: funnelSteps.map(transition),
    retry: summary
      .filter((row) => row.coverage !== "complete")
      .map((row) => ({
        handle: row.handle,
        coverage: row.coverage,
        date,
        source:
          byHandle
            .get(row.handle)
            .gaps?.map((g) => g.source)
            .join("\n") ||
          row.source ||
          "https://x.com/" + row.handle,
        reason:
          byHandle
            .get(row.handle)
            .gaps?.map((g) => g.reason)
            .join("\n") ||
          coverageLabels.get(row.coverage) ||
          "需核实原始来源",
        tabs:
          byHandle
            .get(row.handle)
            .missing?.map((tab) => (tab === "posts" ? "帖子" : "回复"))
            .join("、") || "核对原始来源",
        action:
          (row.coverage === "403" || row.coverage === "blocked"
            ? "访问受限，请核对权限或使用已授权导出"
            : row.coverage === "login"
              ? "重新登录后补采"
              : row.coverage === "review"
                ? "核对原始账号、日期和帖子链接"
                : "补采缺失页面，确认全天覆盖范围") +
          (missingViews.has(row.handle)
            ? " · 补采浏览量 " + missingViews.get(row.handle).join(" ")
            : ""),
      })),
    detail,
    review: review.concat(outsideDay),
    conversion,
    analysis,
    relations,
    metrics: metricEvidence(metrics, metricDictionary),
    changes: releaseEvidence(changes),
    tracking: trackFeedback({ feedback, issues, checkedProjects }),
  };
}
const display = (v) => (v == null || v === "" ? "待核" : String(v));
const escape = (v) =>
  display(v)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
export function csv(rows) {
  const quote = (v) =>
    '"' +
    display(v)
      .replace(/^(?=\s*[=+@-])/, "'")
      .replaceAll('"', '""') +
    '"';
  return [Object.keys(rows[0] ?? {}), ...rows.map((r) => Object.values(r))]
    .map((row) => row.map(quote).join(","))
    .join("\r\n");
}
const labels = {
  expectedAccounts: "应分配账号数",
  assignedAccounts: "已分配账号数",
  channel: "渠道",
  dedup: "去重规则",
  linkage: "关联依据",
  entrants: "分母人数",
  converted: "转化人数",
  lost: "流失人数",
  conversionPercent: "转化率 (%)",
  evidence: "原帖证据",
  publishTarget: "发布目标",
  commentTarget: "评论目标",
  viewsTarget: "浏览达标率目标 (%)",
  viewsPercentGap: "浏览达标率差距（百分点）",
  growthTarget: "周涨粉目标 (%)",
  growthGap: "周涨粉差距（百分点）",
  name: "指标",
  definition: "定义",
  period: "周期",
  value: "数值",
  alternative: "替代证据",
  baseline: "基线版本",
  releaseUrl: "发布记录",
  pageEvidence: "页面证据",
  testedVersion: "实测版本",
  project: "项目",
  step: "步骤",
  symptom: "现象",
  version: "版本",
  expected: "预期",
  actual: "实际",
  impact: "影响",
  suggestion: "建议",
  issue: "关联问题",
  priority: "优先级",
  retest: "复测安排",
  target: "外部账号",
  actions: "有效动作",
  responseUrl: "回应凭证",
  days: "已采集天数",
  growth: "周涨粉率 (%)",
  daysMissed: "未达标日期",
  previousAt: "基准时间",
  snapshotAt: "快照时间",
  previousFollowers: "上次粉丝数",
  original: "原创",
  quote: "引用",
  handle: "账号",
  owner: "负责人",
  group: "分组",
  tabs: "待补采页面",
  action: "下一步",
  coverage: "采集范围",
  source: "来源",
  followers: "粉丝数",
  change: "日变化",
  publish: "发布",
  comment: "主动评论",
  replies: "回复",
  reposts: "转发",
  publishGap: "发布差额",
  commentGap: "评论差额",
  views: "浏览量",
  viewsPassed: "浏览达标数",
  ownPosts: "自有内容",
  viewsPercent: "浏览达标率 (%)",
  status: "状态",
  at: "发布时间",
  type: "内容类型",
  url: "原帖",
  text: "正文",
  media: "媒体",
  likes: "点赞",
  quotes: "引用",
  bookmarks: "收藏",
  shares: "分享",
  parent: "父帖",
  capturedAt: "采集时间",
  featured: "日报精选",
  date: "日期",
  active: "活跃",
  retained: "留存",
  landing: "落地",
  signup: "注册",
  wallet: "钱包连接",
  signupPercent: "注册率",
  walletPercent: "钱包连接率",
  attribution: "归因",
  reason: "待核原因",
};
const coverageLabels = new Map([
  ["complete", "已完整采集"],
  ["partial", "部分采集"],
  ["403", "访问受限（403）"],
  ["login", "需要登录"],
  ["blocked", "访问受限"],
  ["review", "待核对"],
  ["unknown", "未确认"],
]);
export function html(
  {
    date,
    summary,
    detail,
    review,
    conversion,
    analysis,
    retry = [],
    tracking = [],
    metrics = [],
    changes = [],
    relations = [],
    staff = [],
    steps = [],
    week = [],
  },
  editable = false,
) {
  const section = (title, rows) =>
    !rows.length
      ? ""
      : `<h2>${title}</h2><div><table><thead><tr>${Object.keys(rows[0])
          .map((k) => "<th>" + escape(labels[k] ?? k) + "</th>")
          .join("")}</tr></thead><tbody>${rows
          .map(
            (row) =>
              "<tr>" +
              Object.entries(row)
                .map(
                  ([k, v]) =>
                    "<td>" +
                    (k === "url" && /^https:\/\/x\.com\/[a-z0-9_]+\/status\/\d+$/i.test(v)
                      ? '<a href="' + escape(v) + '">' + escape(v) + "</a>"
                      : escape(k === "coverage" ? (coverageLabels.get(v) ?? v) : v)) +
                    "</td>",
                )
                .join("") +
              "</tr>",
          )
          .join("")}</tbody></table></div>`;
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>运营日报 · ${escape(date)}</title>
<style>body{margin:4%;background:#faf9f6;color:#173439;font:15px/1.55 system-ui}h2{margin-top:32px}div{overflow:auto;border:1px solid #ddd;border-radius:12px}table{border-collapse:collapse;background:white;width:100%}td,th{padding:12px 16px;text-align:left;white-space:pre-wrap;min-width:6em;overflow-wrap:anywhere;border-bottom:1px solid #eee}th{background:#164b50;color:white}a{color:#005f72}tr:hover{background:#eef7f6}</style>
<h1>运营日报 · ${escape(date)}</h1><p>UTC+8 · 共 ${summary.length} 个账号 · 采集不全 ${summary.filter((a) => a.coverage !== "complete").length} 个 · 收录 ${detail.length} 条记录 · 待核记录 ${review.length} 条。待核项不按零计算。浏览量为本次采集快照。</p>
${section("待补采与核对", retry)}
<h2>复盘与行动</h2><section style="white-space:pre-wrap;overflow-wrap:anywhere;background:white;padding:18px;border-radius:12px">${escape(analysis)}</section>
${section(
  "矩阵与团队",
  summary.filter((a) => a.group !== "official"),
)}
${section(
  "官方账号",
  summary.filter((a) => a.group === "official"),
)}
${section("员工交付", staff)}${section("自然周复核", week)}${section("分渠道转化核对", steps)}${section("内容明细", detail)}${section("外部互动", relations)}${section("转化漏斗（%）", conversion)}${section("产品指标", metrics)}${section("版本变化核验", changes)}${section("反馈与复测", tracking)}${section("待核记录", review)}${
    editable
      ? `<footer style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:24px;padding:20px;background:white;border-radius:14px">
<button type="button" style="padding:10px 16px;background:#164b50;color:white;border:0;border-radius:8px">导出修订版 HTML</button> 点击复盘区或表格文字可编辑。修改仅在本地生效，请导出保存。指标不会自动重算。<label style="display:flex;align-items:center;gap:12px">审核意见 <textarea style="padding:8px;border-radius:6px"></textarea></label><select style="padding:8px;border-radius:6px" aria-label="审核状态"><option>待审核</option><option>退回修改</option><option>已审核</option></select>
</footer><script type="module">
const cells=document.querySelectorAll("section,td:not(:has(a))");
for(const cell of cells)cell.contentEditable="plaintext-only";
document.querySelector("button").onclick=()=>{
 const copy=document.documentElement.cloneNode(true);
 copy.querySelectorAll("script,footer").forEach(el=>el.remove());
 copy.querySelectorAll("[contenteditable]").forEach(el=>el.removeAttribute("contenteditable"));
 const note=document.createElement("p");
 note.textContent=document.querySelector("select").value+" · "+document.querySelector("textarea").value;
 copy.querySelector("section").after(note);
 const link=document.createElement("a");
 link.href=URL.createObjectURL(new Blob(["<!doctype html>",copy.outerHTML],{type:"text/html;charset=utf-8"}));
 link.download="reviewed-report.html";
 link.click();
 setTimeout(()=>URL.revokeObjectURL(link.href),1000);
};
</script>`
      : ""
  }</html>`;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const result = report(input);
  if (input.previousDays) {
    result.week = weekly([...input.previousDays.map(report), result], input.targets);
  }
  for (const key of [
    "summary",
    ...(result.staff.length ? ["staff"] : []),
    ...(result.steps.length ? ["steps"] : []),
    ...(result.week?.length ? ["week"] : []),
    "retry",
    "detail",
    "review",
    "conversion",
    "relations",
    "tracking",
    ...(result.metrics.length ? ["metrics"] : []),
    ...(result.changes.length ? ["changes"] : []),
  ]) {
    writeFileSync(key + ".csv", "\uFEFF" + csv(result[key]), { flag: "wx" });
  }
  writeFileSync("edit-local.html", html(result, true), { flag: "wx" });
  writeFileSync("report.html", html(result), { flag: "wx" });
  console.log(
    JSON.stringify({
      accounts: result.summary.length,
      retry: result.retry,
      incomplete: result.summary.filter((a) => a.coverage !== "complete").length,
      posts: result.detail.length,
      review: result.review.length,
    }),
  );
}
