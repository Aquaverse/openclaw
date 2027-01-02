// Values are the literal A:M columns from one dedicated worksheet.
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
export function plan({
  values = [],
  readback,
  events,
  channels = {},
  receipts = [],
  followUp = [],
  workbenchOwner,
  scope: requestedScope,
}) {
  if (!Array.isArray(events) || !Array.isArray(values)) {
    throw new Error("Expected events and sheet rows");
  }
  if (
    values.some(
      (row) =>
        !Array.isArray(row) || row.length > 13 || row.some((cell) => typeof cell !== "string"),
    )
  ) {
    throw new Error("Unknown sheet layout; read literal text columns A:M");
  }
  const reviewHeader = ["核对状态", "待确认原因"];
  const hasReview = reviewHeader.every((v, i) => values[0]?.[11 + i] === v);
  if (!hasReview && values.some((row) => row.slice(11, 13).some(Boolean))) {
    throw new Error("Unknown sheet layout in L:M; use a separate worksheet");
  }
  const reviewWrites = [];
  const resolved = new Set();
  const rows = new Map(),
    review = [],
    writes = [];
  const expected = values.map((row) => row.slice(0, 13));
  const change = (row, cells, check = false) => {
    // Review writes follow data writes. Check the ID and the post-update row
    // even when only L:M changes, so a sort cannot attach a note to another task.
    const range = "A" + row + (check ? ":M" : ":K") + row;
    const target = check ? reviewWrites : writes;
    const snapshot = (expected[row - 1] ??= []);
    const before = snapshot.slice(0, check ? 13 : 11);
    const patch = check ? Array(11).fill(null) : [];
    cells.forEach((cell) => {
      const col = patch.length;
      if (before.length && text(before[col]) === cell) {
        patch.push(null);
      } else {
        patch.push(cell ? "'" + cell : "");
        snapshot[col] = cell;
      }
    });
    target.push({ range, values: [patch], expectedValues: before.length ? [before] : [] });
  };
  if (!values.length && events.some((event) => event.updateOnly === true)) {
    throw new Error("Missing tracker; verify the worksheet and task IDs before updating");
  }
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
    if (!row[0] || rows.has(row[0])) {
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
    if (
      !existing &&
      (group.some((event) => event.updateOnly === true) ||
        (values.length > 1 &&
          !group.some((event) => event.create === true && !event.reply && text(event.title))))
    ) {
      review.push({
        id,
        reason: "未找到任务标识，请核对原记录或明确新增",
        sources: group.map((e) => e.source),
      });
      continue;
    }
    const row = existing?.row.slice() ?? columns.map(() => "");
    const sources = new Set(row[9].split("\n").filter(Boolean));
    let conflict = "";
    for (const entry of group.toSorted((a, b) => a.time - b.time)) {
      const prior = row[10] ? timestamp(row[10]) : -1;
      if (entry.time < prior) {
        continue;
      }
      if (
        entry.reply &&
        (!existing ||
          !row[2] ||
          (entry.owner !== undefined && text(entry.owner) !== row[2]) ||
          !text(entry.thread) ||
          !receipts.some(
            (r) =>
              r.id === id &&
              r.thread === entry.thread &&
              r.owner === row[2] &&
              r.sentId &&
              r.due === row[4] &&
              text(r.recipient) &&
              text(r.recipient).toLowerCase() === text(entry.sender).toLowerCase(),
          ))
      ) {
        conflict = "回复无法关联已有任务";
        break;
      }
      if (!entry.reply && entry.resolved === true && entry.time > prior) {
        resolved.add(id);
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
  const restore = [];
  for (const { row, index, original } of rows.values()) {
    if (row.some((value, i) => value !== original?.[i])) {
      change(index, row);
    }
    const task = Object.fromEntries(fields.map((key, i) => [key, row[i]]));
    const missing = ["owner", "priority", "due", "status", "next"].filter(
      (key) => !task[key] && task.status !== "已完成",
    );
    const priorReview = values[index - 1]?.[11];
    const previous = values[index - 1]?.[12] ?? "";
    const conflict = review.find((r) => r.id === task.id)?.reason;
    // An unrelated run must not silently clear an unresolved dispute.
    const retained =
      priorReview && !resolved.has(task.id) && !previous.startsWith("缺少字段：")
        ? previous || "请确认原记录"
        : "";
    const reason =
      conflict ||
      retained ||
      (missing.length
        ? "缺少字段：" + missing.map((key) => columns[fields.indexOf(key)]).join("、")
        : "");
    if (reason) {
      if (!conflict) {
        review.push({ id: task.id, reason, missing });
      }
      task.status = "待核";
      task.next = [!conflict && !retained && task.next, "请核对：" + reason]
        .filter(Boolean)
        .join(" · ");
    }
    if (reason !== previous || Boolean(priorReview) !== Boolean(reason)) {
      if (!hasReview && !reviewWrites.length) {
        change(1, reviewHeader, true);
      }
      change(index, reason ? ["待核", reason] : ["", ""], true);
    }
    // Only existing tasks can be restored. Check the full post-write row, including review cells.
    if (original && readback === undefined) {
      const before = values[index - 1],
        after = expected[index - 1];
      const undo = Array.from({ length: 13 }, (_, i) => {
        const prior = before[i] ?? "";
        if (prior === (after[i] ?? "")) {
          return null;
        }
        return prior ? "'" + prior : "";
      });
      if (undo.some((v) => v !== null)) {
        restore.push({
          range: "A" + index + ":M" + index,
          values: [undo],
          expectedValues: [after],
        });
      }
    }
    weekly.push({ ...task, sources: row[9].split("\n") });
  }
  const missingChannels = [];
  const coverage = [];
  for (const name of new Set(["mail", "github", "fireflies", "wechat", ...Object.keys(channels)])) {
    const channel = channels[name];
    const status = text(channel?.status) || text(channel);
    const checked = status === "checked" && !text(channel?.gap);
    const scope = text(channel?.range) || "范围未提供";
    if (checked) {
      coverage.push([name, "已核对", scope].join(" · "));
      continue;
    }
    missingChannels.push(name);
    const reason = status === "denied" ? "无权限" : status === "partial" ? "仅部分覆盖" : "未核实";
    coverage.push(
      [name, reason, scope, text(channel?.gap), text(channel?.impact) || "可能遗漏安排或变更"]
        .filter(Boolean)
        .join(" · "),
    );
  }
  weekly.sort(
    (a, b) =>
      (a.priority || "~").localeCompare(b.priority || "~") ||
      a.due.localeCompare(b.due) ||
      a.owner.localeCompare(b.owner) ||
      a.id.localeCompare(b.id),
  );
  const groupsByDay = new Map();
  for (const task of weekly) {
    const key = JSON.stringify([task.owner, task.due]);
    const group = groupsByDay.get(key) ?? { owner: task.owner, due: task.due, tasks: [] };
    group.tasks.push(task);
    groupsByDay.set(key, group);
  }
  const deliveries = [...groupsByDay.values()].toSorted(
    (a, b) => (a.due || "~").localeCompare(b.due || "~") || a.owner.localeCompare(b.owner),
  );
  // Read back literal A:M. A moved row or a partial Sheets write requires
  // replanning against the new sheet, never replaying the original ranges.
  const readbackVerified =
    readback === undefined
      ? undefined
      : readback.length === expected.length &&
        expected.every((row, i) =>
          [...columns, ...reviewHeader].every(
            (_, col) => (readback[i]?.[col] ?? "") === (row[col] ?? ""),
          ),
        );
  // The expected assignments come from the source plan, never the edited rows.
  // A matching readback alone only verifies the chosen cells.
  const assignments = requestedScope?.assignments ?? [];
  const missingAssignments = assignments.filter(
    ({ id, owner, due, source, ...expectedFields }) =>
      !text(id) ||
      !text(owner) ||
      !text(due) ||
      !weekly.some(
        (task) =>
          task.id === id &&
          task.owner === owner &&
          task.due === due &&
          task.status !== "待核" &&
          fields.every(
            (key) =>
              !Object.hasOwn(expectedFields, key) ||
              (typeof expectedFields[key] === "string" && task[key] === text(expectedFields[key])),
          ) &&
          events.some(
            (event) =>
              event.id === id &&
              !event.reply &&
              (source === undefined || text(event.source) === text(source)) &&
              text(event.source) &&
              event.owner === owner &&
              event.due === due &&
              task.sources.includes(text(event.source)),
          ),
      ),
  );
  // Keep the source roster independent of the rows selected for this update.
  const members = [...new Set((requestedScope?.members ?? []).map(text))];
  const missingMembers = members.filter(
    (member) =>
      !member ||
      !assignments.some(
        (assignment) => assignment.owner === member && !missingAssignments.includes(assignment),
      ),
  );
  const completion =
    readbackVerified === false ||
    missingAssignments.length ||
    missingMembers.length ||
    review.length ||
    requestedScope?.channels?.some(
      (name) => missingChannels.includes(name) || !Object.hasOwn(channels, name),
    )
      ? "partial"
      : readbackVerified && members.length && assignments.length && requestedScope?.channels?.length
        ? "verified"
        : "unconfirmed";
  // Drafts only. Never select a collaborator by substring or treat an owner as a login.
  const owner = text(workbenchOwner);
  const workbench = [];
  const verified = requestedScope ? completion === "verified" : readbackVerified;
  const allowFollowUp = verified !== false;
  if (owner && allowFollowUp) {
    for (const task of weekly) {
      const record = rows.get(task.id).row;
      const lead = task.owner.split(/[;；]/u)[0].trim();
      const personal =
        task.owner === owner || (lead.endsWith("本人") && lead.slice(0, -2).trimEnd() === owner);
      if (
        !personal ||
        !groups.has(task.id) ||
        review.some((item) => item.id === task.id && !item.reason.startsWith("缺少字段：")) ||
        !["", "进行中", "未开始", "阻塞", "待处理"].includes(record[5])
      ) {
        continue;
      }
      const deadline =
        /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/u.test(task.due) &&
        Number.isFinite(Date.parse(task.due))
          ? task.due
          : undefined;
      workbench.push({
        kind: "project_follow_up",
        title: task.title,
        goal: { text: record[8] || task.title, ...(deadline ? { deadline } : {}) },
        entities: { sourceId: task.id, sources: task.sources, owner: task.owner, due: task.due },
      });
    }
  }
  const drafts = [];
  for (const id of new Set(followUp)) {
    const task = weekly.find((t) => t.id === id);
    if (
      !allowFollowUp ||
      !task ||
      review.some((r) => r.id === id) ||
      !["进行中", "未开始", "阻塞", "待处理"].includes(task.status)
    ) {
      continue;
    }
    if (
      receipts.some(
        (r) =>
          r.id === id &&
          r.owner === task.owner &&
          r.due === task.due &&
          (r.sentId || r.status === "unknown" || r.status === "pending"),
      )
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
  // Older evidence can arrive after a newer row was saved. Keep it in
  // the report, never replay it into the board or treat it as a verified reply.
  const summary = weekly
    .map((t) => {
      const row = rows.get(t.id).row;
      const history = new Set();
      for (const event of (groups.get(t.id) ?? []).toSorted(
        (a, b) => a.time - b.time || a.source.localeCompare(b.source),
      )) {
        if (event.reply || event.time >= timestamp(row[10])) {
          continue;
        }
        const changes = fields.flatMap((key, i) =>
          text(event[key]) && text(event[key]) !== row[i]
            ? [columns[i] + " " + text(event[key])]
            : [],
        );
        if (changes.length || !t.sources.includes(event.source)) {
          history.add(
            ["历史记录（请核对是否仍有效）", event.at, ...changes, event.source].join(" · "),
          );
        }
      }
      const current = [
        t.id,
        t.title,
        t.priority || "优先级待核",
        t.owner || "负责人待核",
        t.status || "进度待核",
        t.due || "日期待核",
        t.evidence ? "凭证 " + t.evidence : "交付待核",
        t.blocker ? "卡点 " + t.blocker : "卡点未记录",
        t.next || "下一步待核",
        ...t.sources,
      ].join(" · ");
      return [current, ...history].join("\n");
    })
    .concat("检索覆盖", coverage, missingChannels.length ? ["未检索不代表没有记录。"] : [])
    .join("\n");
  return {
    readbackVerified,
    verified,
    completion,
    missingAssignments,
    missingMembers,
    restore,
    ...(owner ? { workbench } : {}),
    deliveries,
    writes: readback !== undefined ? [] : writes,
    reviewWrites: readback !== undefined ? [] : reviewWrites,
    weekly,
    review,
    missingChannels,
    drafts,
    summary: requestedScope
      ? [
          `周计划${completion === "verified" ? "已核验" : completion === "partial" ? "未完整核验" : "待核验"}，已匹配 ${assignments.length - missingAssignments.length}/${assignments.length} 项安排。`,
          ...(members.length
            ? [
                `成员覆盖 ${members.length - missingMembers.length}/${members.length}。${missingMembers.length ? "待核对：" + missingMembers.join("、") : ""}`,
              ]
            : []),
          ...missingAssignments
            .slice(0, 5)
            .map(({ owner: assignee, due, id }) => `待核对 · ${assignee} · ${due} · ${id}`),
          summary,
        ].join("\n")
      : readbackVerified
        ? "仅核对了表格内容，未核对周计划覆盖范围。\n" + summary
        : summary,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(plan(JSON.parse(readFileSync(0, "utf8")))));
}
