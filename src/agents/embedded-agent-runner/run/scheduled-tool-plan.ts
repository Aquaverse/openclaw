import { DEFAULT_PROACTIVE_PROMPT } from "../../../cron/default-proactive-prompt.js";
import type { ScheduledCheck } from "../../../cron/scheduled-query.js";
import {
  isCronExecutionInputProvenance,
  type InputProvenance,
} from "../../../sessions/input-provenance.js";

// Only narrow an explicit read-only GitHub lookup. Delivery, mixed goals and
// connector-specific requests keep normal discovery, as do recovery turns.
export function isScheduledGitHubLookup(input?: InputProvenance, check?: ScheduledCheck): boolean {
  if (
    !isCronExecutionInputProvenance(input) ||
    !input?.jobId ||
    !input.runId ||
    input.maintenance ||
    check?.retry !== "available" ||
    check.required.length !== 1 ||
    check.required[0] !== "github"
  ) {
    return false;
  }
  return (
    /只读|仅查询|\bread[- ]only\b/iu.test(check.goal) &&
    /\bgithub_(?:search|read)\b|github.{0,80}(?:issues?\b|prs?\b|pull requests?|待办|议题|拉取请求)|\bgh\s+(?:(?:issue|pr|run)\s+(?:list|view)|search\s+(?:issues|prs))\b/iu.test(
      check.goal,
    ) &&
    !requiresOtherTools(check.goal)
  );
}

function requiresOtherTools(goal: string) {
  return /mcp|__|插件|工具链|邮件|邮箱|发送|投递|推送|写入|表格|日历|网页|联网|机器人|https?:(?!\/\/github\.com\/)|\b(?:plugin|send|post|email|mail|notify|calendar|sheets?|web|slack|telegram|whatsapp|discord|signal|notion|jira)\b/iu.test(
    goal,
  );
}

// Only skip auxiliary discovery for a self-contained, direct GitHub read.
// A continuation can depend on arbitrary tools from the previous turn.
export function isChatGitHubLookup(goal: string) {
  return (
    goal.length <= 1000 &&
    /github/iu.test(goal) &&
    /github_(?:read|search)|issues?\b|prs?\b|pull requests?|待办|议题|拉取请求|仓库|repositor(?:y|ies)/iu.test(
      goal,
    ) &&
    /查询|检索|查看|看看|读取|查一下|搜索|列出|有哪些|\b(?:list|search|read|check|show|find|fetch|look up)\b/iu.test(
      goal,
    ) &&
    !requiresOtherTools(goal) &&
    !/继续|上次|之前|然后|接着|同步|创建|修改|提交|更新到|关闭这些|通知|文件|飞书|钉钉|微信|(?:^|\s)(?:and then|then|continue|create|write|update|close|sync|upload|drive|linear|teams|outlook|gmail|google|confluence|zendesk)\b/iu.test(
      goal,
    )
  );
}

// Never narrow based on job name alone. Keep full discovery for user checklists,
// pending notices, customized instructions and turns with prior business state.
export function isEmptyMaintenance(source: InputProvenance | undefined, prompt: string) {
  if (
    !source?.maintenance ||
    !isCronExecutionInputProvenance(source) ||
    !source.jobId ||
    !source.runId ||
    !prompt.startsWith(`[cron:${source.jobId} `)
  ) {
    return false;
  }
  const end = prompt.indexOf("] ");
  return (
    end > 0 &&
    prompt.startsWith(DEFAULT_PROACTIVE_PROMPT + "\nCurrent time:", end + 2) &&
    !/Automation scratch \(revision |Pending session notices:|Previous meaningful automation result|The previous attempt was interrupted by a Gateway restart/.test(
      prompt,
    )
  );
}

// Only self-contained mailbox reads. Never narrow a handoff, write or mixed search.
export function isChatGmailLookup(prompt: string) {
  if (prompt.length > 600) {
    return false;
  }
  const goal = prompt
    .replace(/只回复(?:收到的|收件)?(?:日期|时间|数量|有或没有)(?=$|[，。；,;\s])/gu, "")
    .replace(/禁止使用其他邮箱或工具/gu, "")
    .replace(
      /(?:是否有|有没有)\s*(?:github|slack|notion|outlook)\s*通知(?=邮件|[（(，。？?]|$)/giu,
      "查询邮件",
    )
    .replace(/(?:主题|标题|发件人)(?:为|是|包含|含有)?\s*(?:“[^”\n]+”|"[^"\n]+")/gu, " ")
    .replace(/\b(?:from|to|subject|label):(?:"[^"\n]*"|[\w@.+-]+)/giu, " ")
    .replace(/(?:来自|发件人为?)\s*(?:github|slack|notion|outlook)\s*的?(?:通知)?邮件/giu, "邮件")
    .replace(
      /(?:不要|无需|禁止|不得|不)(?:写入|发送|发信|修改|回复|转发|标记已读|删除|归档|访问网页|联网)(?:邮件)?(?:(?:、|或)(?:写入|发送|发信|修改|回复|转发|标记已读|删除|归档|访问网页|联网)(?:邮件)?)*(?=$|[，。；,;\s])/gu,
      "",
    )
    .replace(
      /\bdo not (?:send|delete|reply|forward|archive|mark as read)(?: (?:or|and) (?:send|delete|reply|forward|archive))?(?: emails?)?(?=$|[.,;!])/giu,
      "",
    );
  return (
    /(?<!@)\bgmail\b/iu.test(goal) &&
    /只读核实|查询|查找|检索|查看|看看|读取|查一下|查下|查查|搜索|列出|有哪些|未读|最近.{0,10}邮件|\b(?:list|search|read|check|show|find|fetch|look up)\b/iu.test(
      goal,
    ) &&
    !/mcp|__|https?:|插件|继续|上次|之前|然后|接着|同时|并且|同步|创建|修改|写入|更新|草稿|回复|转发|通知|投递|发送|删除|标记|归档|移动|下载|日历|表格|文档|文件|网页|联网|浏览器|飞书|钉钉|微信|企业邮箱|其他邮箱|github|slack|notion|outlook|imap|smtp|telegram|whatsapp|calendar|drive|sheets|docs|\b(?:and|then|also|send|write|reply|post|forward|draft|delete|move|archive|mark|label|download|web|browser|continue|sync|jira|teams|discord|signal|search the internet)\b/iu.test(
      goal,
    )
  );
}
