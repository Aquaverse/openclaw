// Values are the formatted A:K columns from one dedicated worksheet.
// No network or credentials: the connected Sheets tools own all reads and writes.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const columns = [
  "任务标识",
  "事项",
  "负责人",
  "优先级",
  "截止日期",
  "进展",
  "交付凭证",
  "卡点",
  "下一步",
  "来源",
  "更新时间",
];
const fields = ["id", "title", "owner", "priority", "due", "status", "evidence", "blocker", "next"];
const text = (value) => (typeof value === "string" ? value.trim() : "");
function timestamp(value) {
  if (
    !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  ) {
    throw new Error("Provide an ISO timestamp with timezone");
  }
  return Date.parse(value);
}
export function plan({ values = [], events, channels = {}, receipts = [], followUp = [] }) {
  if (!Array.isArray(events) || !Array.isArray(values)) {
    throw new Error("Expected events and sheet rows");
  }
  const rows = new Map(),
    review = [],
    writes = [];
  const change = (row, cells) =>
    writes.push({ range: "A" + row + ":K" + row, values: [cells.map((v) => (v ? "'" + v : ""))] });
  if (!values.length) {
    change(1, columns);
  } else if (columns.some((v, i) => v !== values[0][i])) {
    throw new Error("Unknown sheet layout; use a separate worksheet");
  }
  for (const [index, cells] of values.entries()) {
    if (!index || !cells.length) {
      continue;
    }
    const row = columns.map((_, i) => text(cells[i]));
    if (!row[0] || rows.has(row[0]) || cells.some((v) => typeof v !== "string")) {
      throw new Error("Invalid or duplicate existing task at row " + (index + 1));
    }
    timestamp(row[10]);
    rows.set(row[0], { index: index + 1, row, original: row.slice() });
  }
  let next = Math.max(2, values.length + 1);
  const groups = new Map();
  for (const event of events) {
    const id = text(event.id),
      source = text(event.source);
    if (!id || !source || /[\r\n]/.test(id + source)) {
      review.push({ id, source, reason: "缺少唯一标识或来源" });
      continue;
    }
    const group = groups.get(id) ?? [];
    group.push({ ...event, id, source, time: timestamp(event.at) });
    groups.set(id, group);
  }
  for (const [id, group] of groups) {
    const existing = rows.get(id);
    const row = existing?.row.slice() ?? columns.map(() => "");
    const sources = new Set(row[9].split("\n").filter(Boolean));
    let conflict = "";
    for (const entry of group.toSorted((a, b) => a.time - b.time)) {
      if (
        entry.reply &&
        (!existing ||
          !row[2] ||
          (entry.owner !== undefined && text(entry.owner) !== row[2]) ||
          !text(entry.thread) ||
          !receipts.some(
            (r) => r.id === id && r.thread === entry.thread && r.owner === row[2] && r.sentId,
          ))
      ) {
        conflict = "回复无法关联已有任务";
        break;
      }
      const prior = row[10] ? timestamp(row[10]) : -1;
      if (entry.time < prior) {
        continue;
      }
      if (text(entry.status) === "已完成" && row[5] !== "已完成" && !text(entry.evidence)) {
        conflict = "缺少本次交付凭证";
        break;
      }
      for (const [i, key] of fields.entries()) {
        if (entry[key] === undefined) {
          continue;
        }
        const value = text(entry[key]);
        if (!value && !(key === "blocker" && entry[key] === "")) {
          conflict = "字段不明确";
          break;
        }
        if (entry.time === prior && row[i] && row[i] !== value) {
          conflict = "相同时间存在冲突";
          break;
        }
        row[i] = value;
      }
      if (conflict) {
        break;
      }
      sources.add(entry.source);
      row[10] = new Date(entry.time).toISOString();
    }
    row[9] = [...sources].toSorted().join("\n");
    if (!row[1]) {
      conflict = "缺少事项";
    }
    if (row[5] === "已完成" && !row[6]) {
      conflict = "缺少交付凭证";
    }
    if (conflict) {
      review.push({ id, reason: conflict, sources: group.map((e) => e.source) });
      continue;
    }
    if (!existing && [...rows.values()].some((item) => item.row[1] === row[1])) {
      review.push({ id, reason: "同名异标识，请确认关联", sources: [...sources] });
      continue;
    }
    rows.set(id, { index: existing?.index ?? next++, row, original: existing?.original });
  }
  const weekly = [];
  for (const { row, index, original } of rows.values()) {
    if (row.some((value, i) => value !== original?.[i])) {
      change(index, row);
    }
    const task = Object.fromEntries(fields.map((key, i) => [key, row[i]]));
    if (review.some((r) => r.id === task.id)) {
      task.status = "待核";
      task.next = "确认来源冲突，暂停催办";
    }
    const missing = ["owner", "priority", "due", "status", "next"].filter(
      (key) => !task[key] && task.status !== "已完成",
    );
    if (missing.length) {
      review.push({ id: task.id, missing });
    }
    weekly.push({ ...task, sources: row[9].split("\n") });
  }
  const missingChannels = ["mail", "github", "fireflies", "wechat"].filter(
    (k) => channels[k] !== "checked",
  );
  weekly.sort(
    (a, b) => (a.priority || "~").localeCompare(b.priority || "~") || a.due.localeCompare(b.due),
  );
  const drafts = [];
  for (const id of new Set(followUp)) {
    const task = weekly.find((t) => t.id === id);
    if (
      !task ||
      review.some((r) => r.id === id) ||
      !["进行中", "未开始", "阻塞", "待处理"].includes(task.status)
    ) {
      continue;
    }
    if (
      receipts.some((r) => r.id === id && r.owner === task.owner && r.due === task.due && r.sentId)
    ) {
      continue;
    }
    drafts.push({
      id,
      owner: task.owner,
      due: task.due,
      subject: "[" + id + "] " + task.title.replace(/[\r\n]+/g, " "),
      body:
        "请更新「" +
        task.title +
        "」的进度、交付凭证与卡点。截止日期 " +
        task.due +
        "，下一步：" +
        task.next,
    });
  }
  const summary = weekly
    .map((t) =>
      [
        t.id,
        t.title,
        t.owner || "负责人待核",
        t.status || "进度待核",
        t.due || "日期待核",
        t.evidence ? "凭证 " + t.evidence : "交付待核",
        t.blocker ? "卡点 " + t.blocker : "卡点未记录",
        t.next || "下一步待核",
        ...t.sources,
      ].join(" · "),
    )
    .join("\n");
  return { writes, weekly, review, missingChannels, drafts, summary };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(plan(JSON.parse(readFileSync(0, "utf8")))));
}
