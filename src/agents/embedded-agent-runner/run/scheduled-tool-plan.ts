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
    !/mcp|__|插件|工具链|邮件|邮箱|发送|投递|推送|写入|表格|日历|网页|联网|机器人|https?:(?!\/\/github\.com\/)|\b(?:plugin|send|post|email|mail|notify|calendar|sheets?|web|slack|telegram|whatsapp|discord|signal|notion|jira)\b/iu.test(
      check.goal,
    )
  );
}
