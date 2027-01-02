import { isAutomationsToolName } from "../agents/tools/automations-tool-name.js";
import { listQuery } from "./github-list-query.js";

// Invocation-local facts only. Neither previous messages nor record_result prove a lookup.
const sources = [
  ["github", /github|git\s*issue|\bgh\s+(?:issue|pr|api|search|run)\b/iu],
  ["mail", /邮件|邮箱|收件箱|\b(?:inbox|gmail|emails?)\b/iu],
  ["sheets", /google\s*sheets?|谷歌表格|电子表格|sheets\.google|docs\.google\.com\/spreadsheets/iu],
  ["calendar", /日历|日程|\bcalendar\b/iu],
  ["social", /推文|推特|(?:^|\s)X\s*(?:日报|帖子|账号)|\b(?:twitter|tweets?|x\.com)\b/iu],
  [
    "automation",
    /(?:定时任务|自动化|cron|automation).{0,10}(?:运行历史|执行历史|执行记录|运行记录|投递记录|run history|delivery history)/iu,
  ],
  ["telegram", /telegram|\btg\b/iu],
  ["whatsapp", /whatsapp/iu],
  ["slack", /slack/iu],
  ["discord", /discord/iu],
  ["web", /网页|网站|联网|\bweb(?:site)?\b|https?:\/\//iu],
] as const;
type Source = (typeof sources)[number][0] | "lookup";
export type ScheduledCheck = {
  goal: string;
  required: Source[];
  repository?: string;
  attempted: Set<Source>;
  githubFallbackCallId?: string;
  githubPage?: { filter: string; next: number };
  verified: Set<Source>;
  calls: number;
  sheetTargets?: { required: number; verified: Set<string> };
  unverifiedSheetWrite?: "pending" | "uncertain";
  replayUnsafe?: boolean;
  modelRetried?: boolean;
  modelTimeout?: "unsafe" | "exhausted" | "deferred";
  retry: "available" | "restart" | "continued";
};

// Classify just the original task, never the platform preamble, scratch or prior results.
export function createScheduledCheck(goal: string, restarting: boolean): ScheduledCheck {
  const required = new Set<Source>();
  const reminder =
    /^(?:每天|每日|每周|工作日|请|please\s+|\d+[:：]\d+|\s)*(?:提醒我|提醒用户|提醒[：:]|remind\b|send (?:a )?reminder\b)/iu.test(
      goal,
    );
  const lookup =
    /查询|检索|搜索|拉取|获取|读取|监控|抓取|查找|查一下|查收|采集|巡检|同步|实时查看|\b(?:search|query|fetch|look up|retrieve|poll|scan|sync|scrape)\b/iu;
  const inspect =
    /检查|查看|看看|查下|跟踪|有哪些|有无|有没有|汇总|摘要|整理|\b(?:check|inspect|list|read|review|summarize|monitor|track)\b/iu;
  const liveData =
    /天气|价格|库存|工单|待办|新闻|日志|数据|消息|订单|告警|最新动态|未读|变动|更新情况|队列|服务状态|运行状态|余额|行情|实时|群聊|\b(?:queue|status|balances?|weather|prices?|tickets?|news|logs?|alerts?|orders?|messages?|servers?|incidents?|deployments?|releases?)\b/iu;
  // A simulated subject is not a live request. Strip only that subject when
  // the next instruction specifies a literal response and forbids tools.
  // Keep every subsequent clause, including any actual lookup.
  const simulation =
    /^\s*(?:[^。；;！!?，,\n.]{1,100}的模拟测试|simulate\s+[^。；;！!?，,\n.]{1,100})[。.！!]\s*(?=(?:仅回复|只回复|only reply)\s*(?!NO_REPLY\b)[\p{L}\d_-]+[。.,，；;]\s*(?:禁止调用工具|不要调用工具|do not use tools\b))/iu.exec(
      goal,
    );
  const intent =
    simulation && !/实际|真实|然后|并且|\b(?:real|actual|then)\b/iu.test(simulation[0])
      ? goal.slice(simulation[0].length)
      : goal;
  // A context-only review (for example an existing heartbeat checklist) can
  // use the supplied context. Require evidence when it names live data.
  if (!reminder) {
    for (const part of intent.split(
      /[。；;！!?\n]|(?:然后|并且|并|，|,|\bthen\b|\band\b)\s*(?=(?:查询|检查|监控|读取|拉取|搜索|获取|查看|check\b|fetch\b|search\b|read\b))/iu,
    )) {
      const clause = part.split(
        /(?:然后|并|，|,|\band\b|\bthen\b)\s*(?:(?:将|把)(?:结果|日报|报告|摘要))?(?:发送|写入|投递|更新|同步到|send\b|write\b|post\b|email\s+(?:the|a|me)\b)|(?:通过|via )\s*(?:邮件|邮箱|gmail|email|telegram|whatsapp|slack|discord)(?=\s*(?:发送|通知|投递|推送|$|[，,]))/iu,
      )[0];
      if (
        !clause ||
        /^(?:\s|请)*(?:无需查询|不需要查询|仅根据以下|根据以下|根据下列|写一|生成一|撰写|起草|draft\b|write\b|compose\b|generate\b|翻译|改写|提醒)/iu.test(
          clause,
        )
      ) {
        continue;
      }
      const explicit =
        lookup.test(clause) ||
        /\bgh\s+(?:issue|pr|run|api|search)\b|github_(?:read|search)/iu.test(clause);
      const current =
        /(?:今日|今天|最新|实时|本周|未读|today[’\x27]s|latest|current|unread)/iu.test(clause) &&
        (liveData.test(clause) || sources.some(([, pattern]) => pattern.test(clause)));
      if (!explicit && !current && !inspect.test(clause)) {
        continue;
      }
      let known = false;
      for (const [name, pattern] of sources) {
        if (pattern.test(clause) && !(known && name === "web")) {
          required.add(name);
          known = true;
        }
      }
      if (!known && (explicit || liveData.test(clause))) {
        required.add("lookup");
      }
    }
  }
  // A generic reference to "data" does not add a second query to a named one.
  if (required.size > 1) {
    required.delete("lookup");
  }
  const repository = /(?:--repo(?:=|\s+)|github\.com\/(?:repos\/)?|github\s+)([\w.-]+\/[\w.-]+)/iu
    .exec(goal)?.[1]
    ?.toLowerCase();
  // Only explicit unconditional writes. A reminder or a conditional sync can
  // legitimately finish without touching the destination.
  const write =
    /(?:^|[，,。；;\n]|并|然后|\bthen\s+|\band\s+)\s*(?:请|please\s+)?\s*(?:写入|更新|回写|同步到|追加到|(?:write to|update|append to)\s+)\s*(?:google\s*sheets?(?![a-z])|谷歌表格)/iu.exec(
      intent,
    );
  const needsWrite =
    !reminder &&
    write !== null &&
    !/(?:不要|无需|禁止|\b(?:never|not)\b)[^，,。；;\n]*$/iu.test(intent.slice(0, write.index)) &&
    !/(?:如果|若|仅当|才写|变化时|有变化再|无变化|模拟|草稿|示例|如何|\b(?:if|when|unless|draft|simulate|how to|only on)\b)/iu.test(
      intent,
    );
  const count =
    needsWrite &&
    /(?:google\s*sheets?|谷歌表格)\s*(?:的\s*)?(?:([一二两三四五六七八九十]|\d+)\s*张(?:关联)?(?:工作)?表|([1-9]\d*)\s+(?:tabs|worksheets)\b)/iu.exec(
      intent,
    );
  const quantity = count ? (count[1] ?? count[2]) : undefined;
  const requiredTabs = quantity
    ? Number(quantity) || "零一二三四五六七八九十".indexOf(quantity.replace("两", "二"))
    : 1;
  return {
    goal,
    required: [...required],
    unverifiedSheetWrite: needsWrite ? "pending" : undefined,
    sheetTargets: requiredTabs > 1 ? { required: requiredTabs, verified: new Set() } : undefined,
    repository,
    attempted: new Set(),
    verified: new Set(),
    calls: 0,
    retry: restarting ? "restart" : "available",
  };
}

export function missingQueries(check?: ScheduledCheck) {
  return check?.required.filter((source) => !check.verified.has(source)) ?? [];
}

const readAction =
  /(?:^|[._-])(?:get|read|list|search|query|fetch|lookup|history|find|retrieve|scan|inspect)(?:[._-]|$)/iu;

export function observeScheduledTool(
  check: ScheduledCheck,
  tool: string,
  args: Record<string, unknown> | undefined,
  details: Record<string, unknown> | undefined,
  success: boolean,
  toolCallId?: string,
) {
  check.calls++;
  if (tool === "google_sheets_values_update") {
    // A later read or a successful write to another tab cannot settle this one.
    check.replayUnsafe = true;
    if (
      !success ||
      details?.verifiedRange !== args?.range ||
      !details?.verifiedRange ||
      details.partial === true ||
      details.incomplete === true ||
      details.ok === false ||
      details.success === false
    ) {
      check.unverifiedSheetWrite = "uncertain";
    } else if (
      check.unverifiedSheetWrite === "pending" &&
      details.updatedCells !== 0 &&
      details.updatedRows !== 0
    ) {
      const targets = check.sheetTargets;
      if (
        targets &&
        typeof args?.spreadsheetId === "string" &&
        typeof args.range === "string" &&
        args.range.lastIndexOf("!") > 0
      ) {
        const tab = args.range.slice(0, args.range.lastIndexOf("!"));
        const name = tab.startsWith("'") ? tab.slice(1, -1).replaceAll("''", "'") : tab;
        targets.verified.add(JSON.stringify([args.spreadsheetId, name.toLowerCase()]));
      }
      if (!targets || targets.verified.size >= targets.required) {
        check.unverifiedSheetWrite = undefined;
      }
    }
  }
  if (!check.required.length) {
    return;
  }
  const url = typeof args?.url === "string" ? URL.parse(args.url) : null;
  const action = typeof args?.action === "string" ? args.action : "";
  const connector = tool.replace(/^mcp__/u, "");
  let source: Source | undefined;
  let repository = typeof args?.repository === "string" ? args.repository : undefined;
  if (tool === "exec" || tool === "bash") {
    if (details?.status !== "completed") {
      return;
    }

    let command = typeof args?.command === "string" ? args.command.trim() : "";
    // A successful && chain proves both the exact login check and the final
    // list succeeded. Never take evidence from a pipeline after the lookup.
    const guarded = /^gh api user --jq \.login \| grep -Fx ([a-zA-Z0-9-]+) && (gh .+)$/u.exec(
      command,
    );
    if (guarded) {
      // Accept only the lossless baseline projection used by legacy jobs.
      const list = guarded[2]!.replace(/ --jq 'map\(\{number,title,updatedAt\}\)'$/u, "");
      const query = listQuery(list, check);
      const login = guarded[1]!.toLowerCase();
      const expected = /--assignee(?:=|\s+)([a-z0-9-]+)/iu.exec(check.goal)?.[1];
      if (
        !query ||
        query.assignee.toLowerCase() !== login ||
        (expected && expected.toLowerCase() !== login)
      ) {
        return;
      }
      command = list;
    }
    if (/\s(?:--help|-h)\b|[;&|\n\x60<>]|\$\(/u.test(command)) {
      return;
    }
    if (
      /^(?:\S*\/)?gh\s+(?:(?:issue|pr|run)\s+(?:list|view)\b|search\s+(?:issues|prs)\b|api\s+\/?repos\/)/iu.test(
        command,
      )
    ) {
      if (/\s-(?:X|f|F|-(?:method|field|raw-field|input))\S*/u.test(command)) {
        return;
      }
      source = "github";
      repository = /(?:--repo(?:=|\s+)|-R\s+|repos\/)[\x22']?([\w.-]+\/[\w.-]+)/iu.exec(
        command,
      )?.[1];
    } else if (/^gog\s+(?:gmail|sheets|calendar)\s+(?:list|search|get|events)\b/u.test(command)) {
      source = command.startsWith("gog gmail")
        ? "mail"
        : command.startsWith("gog sheets")
          ? "sheets"
          : "calendar";
    } else if (
      /^(?:kubectl|aws|docker|jira|git)\s+(?:get|list|describe|log|logs|status|ps|search)\b/u.test(
        command,
      )
    ) {
      source = "lookup";
    }
  } else if (isAutomationsToolName(tool) && action === "runs") {
    source = "automation";
  } else if (
    tool === "web_fetch" ||
    tool === "web_search" ||
    (tool === "browser" && ["navigate", "snapshot", "open"].includes(action))
  ) {
    source = "web";
    if (url && ["github.com", "api.github.com"].includes(url.hostname)) {
      source = "github";
    }
    if (url?.hostname === "docs.google.com" && url.pathname.startsWith("/spreadsheets/")) {
      source = "sheets";
    }
    if (url && /(?:^|\.)(?:x|twitter)\.com$/u.test(url.hostname)) {
      source = "social";
    }
  } else if (tool === "read") {
    if (
      typeof args?.path === "string" &&
      !/(?:^|\/)(?:SKILL|AGENTS|HEARTBEAT|SOUL|TOOLS|MEMORY|USER|IDENTITY)\.md$/iu.test(args.path)
    ) {
      source = "lookup";
    }
  } else if (
    !/^(?:memory|sessions?|skills?|tools?|automations?|cron|agents?)(?:[._-]|$)/u.test(tool) &&
    (readAction.test(action || tool) || /^(?:calendar_events|weather)$/u.test(tool))
  ) {
    const provider =
      tool === "message" && typeof args?.channel === "string" ? args.channel : connector;
    if (/^github(?:[._-]|$)/iu.test(provider)) {
      source = "github";
    } else if (/^(?:email|gmail|outlook_mail)(?:[._-]|$)/iu.test(provider)) {
      source = "mail";
    } else if (/^(?:google[_-]?)?sheets(?:[._-]|$)/iu.test(provider)) {
      source = "sheets";
    } else if (/calendar/iu.test(provider)) {
      source = "calendar";
    } else if (/^(?:twitter|x)(?:[._-]|$)/iu.test(provider)) {
      source = "social";
    } else {
      const channel = provider.toLowerCase().split(/[._-]/u)[0];
      source =
        channel === "telegram" ||
        channel === "whatsapp" ||
        channel === "slack" ||
        channel === "discord"
          ? channel
          : "lookup";
    }
  }
  if (!source || (source === "automation" && !check.required.includes("automation"))) {
    return;
  }
  if (tool === "github_read" && /gh\s+issue\s+list|github_search/iu.test(check.goal)) {
    return;
  }
  if (source === "github" && check.repository) {
    repository ??= url?.pathname.match(/^\/(?:repos\/)?([^/]+\/[^/]+)/u)?.[1];
    if (check.repository !== repository?.toLowerCase()) {
      return;
    }
  }
  check.attempted.add(source);
  check.attempted.add("lookup");
  // A successful nested fallback finishes before its failed parent exec.
  if (tool === "exec" && toolCallId && toolCallId === check.githubFallbackCallId) {
    return;
  }
  // Later failures or unfinished pages must not inherit evidence from an
  // earlier successful call (e.g. a mailbox search followed by a failed read).
  check.verified.delete(source);
  if (check.required.includes("lookup")) {
    check.verified.delete("lookup");
  }
  if (
    !success ||
    ((tool === "exec" || tool === "bash") &&
      (details?.exitCode !== 0 || details.spillTruncated === true)) ||
    (tool !== "github_search" && details?.nextPage != null) ||
    (source === "social" &&
      typeof details?.nextPageToken === "string" &&
      details.nextPageToken.trim() !== "") ||
    (source === "social" &&
      details?.meta &&
      typeof details.meta === "object" &&
      "next_token" in details.meta &&
      typeof details.meta.next_token === "string" &&
      details.meta.next_token.trim() !== "") ||
    details?.ok === false ||
    details?.success === false ||
    details?.incomplete === true ||
    details?.incompleteSearch === true ||
    (typeof details?.status === "string" &&
      /^(?:pending|queued|running|failed|error|blocked|denied|partial|incomplete|rate[-_]limited|quota[-_]exceeded|cancelled|canceled|timeout|timed_out|approval-pending)$/iu.test(
        details.status,
      )) ||
    details?.limited === true ||
    details?.partial === true ||
    details?.truncated === true ||
    details?.error ||
    (typeof details?.status === "number" && details.status >= 400) ||
    (typeof details?.statusCode === "number" && details.statusCode >= 400)
  ) {
    return;
  }
  if (tool === "github_search") {
    const expectedAssignee = /--assignee(?:=|\s+)([a-z0-9-]+)/iu.exec(check.goal)?.[1];
    if (
      expectedAssignee &&
      expectedAssignee.toLowerCase() !== String(args?.assignee).toLowerCase()
    ) {
      return;
    }
    const page = args?.page ?? 1;
    const filter = JSON.stringify([
      repository,
      args?.assignee,
      args?.kind,
      args?.state,
      args?.query,
    ]);
    if (page !== 1 && (check.githubPage?.filter !== filter || check.githubPage.next !== page)) {
      return;
    }
    if (details?.nextPage != null) {
      if (typeof page === "number" && details.nextPage === page + 1) {
        check.githubPage = { filter, next: page + 1 };
      }
      return;
    }
    delete check.githubPage;
  }
  check.verified.add(source);
  check.verified.add("lookup");
}
