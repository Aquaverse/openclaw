// Invocation-local facts only. Neither previous messages nor record_result prove a lookup.
const sources = [
  ["github", /github|git\s*issue|\bgh\s+(?:issue|pr|api|search|run)\b/iu],
  ["mail", /邮件|邮箱|收件箱|\b(?:inbox|gmail|emails?)\b/iu],
  ["sheets", /google\s*sheets?|谷歌表格|电子表格|sheets\.google|docs\.google\.com\/spreadsheets/iu],
  ["calendar", /日历|日程|\bcalendar\b/iu],
  ["social", /推文|推特|(?:^|\s)X\s*(?:日报|帖子|账号)|\b(?:twitter|tweets?|x\.com)\b/iu],
  ["web", /网页|网站|联网|\bweb(?:site)?\b|https?:\/\//iu],
] as const;
type Source = (typeof sources)[number][0] | "lookup";
export type ScheduledCheck = {
  goal: string;
  required: Source[];
  repository?: string;
  verified: Set<Source>;
  calls: number;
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
  // A context-only review (for example an existing heartbeat checklist) can
  // use the supplied context. Require evidence when it names live data.
  if (!reminder) {
    for (const part of goal.split(/[。；;！!?\n]/u)) {
      const clause = part.split(
        /(?:然后|并|，|,|\band\b|\bthen\b)\s*(?:发送|写入|投递|更新|send\b|write\b|post\b)|(?:通过|via )\s*(?:邮件|邮箱|gmail|email)/iu,
      )[0];
      if (
        !clause ||
        /^(?:\s|请)*(?:无需查询|不需要查询|仅根据以下|根据下列|写一|生成一|撰写|起草|draft\b|write\b|compose\b|generate\b|翻译|改写|提醒)/iu.test(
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
  return {
    goal,
    required: [...required],
    repository,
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
) {
  check.calls++;
  if (
    !success ||
    !check.required.length ||
    details?.ok === false ||
    details?.success === false ||
    details?.incomplete === true ||
    details?.limited === true ||
    details?.partial === true ||
    details?.truncated === true ||
    details?.error ||
    (typeof details?.status === "number" && details.status >= 400) ||
    (typeof details?.statusCode === "number" && details.statusCode >= 400)
  ) {
    return;
  }
  const url = typeof args?.url === "string" ? URL.parse(args.url) : null;
  const action = typeof args?.action === "string" ? args.action : "";
  let source: Source | undefined;
  let repository = typeof args?.repository === "string" ? args.repository : undefined;
  if (tool === "exec" || tool === "bash") {
    if (details?.status !== "completed" || details.exitCode !== 0) {
      return;
    }
    const command = typeof args?.command === "string" ? args.command.trim() : "";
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
  } else if (
    tool === "web_fetch" ||
    tool === "web_search" ||
    (tool === "browser" && ["navigate", "snapshot", "open"].includes(action))
  ) {
    source = "web";
    if (url && ["github.com", "api.github.com"].includes(url.hostname)) {
      source = "github";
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
    source = /^github[._-]/u.test(tool)
      ? "github"
      : /^(?:email|gmail|outlook_mail)[._-]/u.test(tool)
        ? "mail"
        : /^(?:google_)?sheets[._-]/u.test(tool)
          ? "sheets"
          : /calendar/u.test(tool)
            ? "calendar"
            : /^(?:twitter|x)[._-]/u.test(tool)
              ? "social"
              : "lookup";
  }
  if (!source) {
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
  check.verified.add(source);
  check.verified.add("lookup");
}
