import { isRecord } from "@openclaw/normalization-core/record-coerce";
import type { ScheduledCheck } from "../cron/scheduled-query.js";
import {
  isConnectorTransportFailure,
  resolveSystemHttpsProxy,
} from "../infra/net/connector-proxy.js";
import { hasProxyEnvConfigured, matchesNoProxy } from "../infra/net/proxy-env.js";
import { logInfo } from "../logger.js";
import type { AnyAgentTool } from "./tools/common.js";

// Only translate plain lists with the same filters. Never replay shell syntax,
// gh api, implicit identities (@me), custom hosts or operations with side effects.
function listQuery(command: string, check: ScheduledCheck) {
  if (!/^gh (?:issue|pr) list [a-zA-Z0-9_., /-]+$/u.test(command) || /[\r\n]/u.test(command)) {
    return;
  }
  const [, kind, , ...args] = command.split(/ +/u);
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i],
      value = args[i + 1];
    if (
      !key ||
      !value ||
      value.startsWith("-") ||
      flags.has(key) ||
      !["--repo", "--state", "--assignee", "--limit", "--json"].includes(key)
    ) {
      return;
    }
    flags.set(key, value);
  }
  const repository = flags.get("--repo");
  const assignee = flags.get("--assignee");
  const state = flags.get("--state") ?? "open";
  if (
    !repository ||
    repository.toLowerCase() !== check.repository ||
    !assignee ||
    !/^[a-z0-9][a-z0-9-]*$/iu.test(assignee) ||
    !["open", "closed", "all"].includes(state) ||
    !/^[1-9][0-9]{0,3}$/u.test(flags.get("--limit") ?? "30") ||
    !flags
      .get("--json")
      ?.split(",")
      .every((key) =>
        ["number", "title", "url", "state", "updatedAt", "labels", "assignees"].includes(key),
      )
  ) {
    return;
  }
  return { repository, assignee, state, kind: kind === "issue" ? "issue" : "pull", page: 1 };
}

// Use the OS route on the first gh call. Never take proxy overrides from
// model arguments or restart a shell command that has already run.
export async function applyScheduledGitHubProxy(
  command: string,
  check: ScheduledCheck,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
) {
  const url = "https://api.github.com/";
  if (
    !check.required.includes("github") ||
    !listQuery(command, check) ||
    env.GH_HOST ||
    hasProxyEnvConfigured(env) ||
    matchesNoProxy(url, env)
  ) {
    return;
  }
  const proxy = await resolveSystemHttpsProxy(url, signal);
  if (proxy) {
    env.HTTPS_PROXY = proxy;
    logInfo("[cron-check] github route=gh-system-proxy");
  }
}

export function withScheduledGitHubRead(
  tool: AnyAgentTool,
  check: ScheduledCheck,
  current: () => boolean,
  search: () => { id: string; dispatch: AnyAgentTool } | undefined,
): AnyAgentTool {
  return {
    ...tool,
    async execute(id, args, signal, onUpdate) {
      if (
        !isRecord(args) ||
        typeof args.command !== "string" ||
        args.env ||
        args.node ||
        args.background ||
        args.pty ||
        args.durable ||
        (args.host && args.host !== "gateway") ||
        signal?.aborted ||
        check.retry === "restart" ||
        /(?:只允许|只能|仅限|仅用|只用|仅使用|只使用)\s*(?:使用\s*)?(?:[\w./-]+\/)?(?:gh\b|命令行)|(?:禁止|不要|不得|不允许).{0,16}(?:回退|插件|连接|其他方式)|\bonly (?:use )?(?:[\w./-]+\/)?gh\b|\bgh only\b|\bno fallback\b/iu.test(
          check.goal,
        ) ||
        check.attempted.has("github")
      ) {
        return tool.execute(id, args, signal, onUpdate);
      }
      const query = listQuery(args.command, check);
      if (!query) {
        return tool.execute(id, args, signal, onUpdate);
      }
      // Historical read-only list jobs may contain a generated CLI example. Keep
      // evidence on the nested authorized call, never manufacture a shell exit.
      if (
        /只读|仅查询|\bread[- ]only\b/iu.test(check.goal) &&
        current() &&
        !process.env.GH_HOST &&
        !args.workdir &&
        !args.elevated
      ) {
        const target = search();
        if (target) {
          const started = performance.now();
          try {
            const page = await target.dispatch.execute(id, { id: target.id, args: query }, signal);
            return {
              ...page,
              content: [
                {
                  type: "text" as const,
                  text: "github_search via Gateway. No shell ran. Follow nextPage before comparing. Keep the baseline on incomplete results.",
                },
                ...page.content,
              ],
            };
          } finally {
            logInfo(
              `[cron-check] github route=connected-first elapsedMs=${Math.round(performance.now() - started)}`,
            );
          }
        }
      }
      const result = await tool.execute(id, args, signal, onUpdate);
      const d = result.details;
      if (
        !isRecord(d) ||
        d.status !== "completed" ||
        d.exitCode !== 1 ||
        d.nodeId ||
        typeof d.aggregated !== "string" ||
        !/\bapi\.github\.com\b/iu.test(d.aggregated) ||
        !(
          isConnectorTransportFailure(new Error(d.aggregated)) ||
          /\bHTTP (?:401|403|404)\b/iu.test(d.aggregated)
        ) ||
        signal?.aborted ||
        check.attempted.has("github") ||
        !current()
      ) {
        return result;
      }
      const target = search();
      if (!target) {
        return result;
      }
      try {
        // Dispatch through the live tool catalog. Its nested lifecycle owns lookup evidence.
        check.githubFallbackCallId = id;
        const alternate = await target.dispatch.execute(id, { id: target.id, args: query }, signal);
        logInfo("[cron-check] github route=connected-search returned");
        return {
          ...result,
          content: [
            ...result.content,
            {
              type: "text",
              text: "gh failed. Separate github_search result follows. Check required fields and follow nextPage before comparing. Never infer closures from partial results.",
            },
            ...alternate.content,
          ],
        };
      } catch {
        signal?.throwIfAborted();
        logInfo("[cron-check] github route=connected-search failed");
        return {
          ...result,
          content: [
            ...result.content,
            {
              type: "text",
              text: "Connected GitHub search also failed. Report blocked and keep the last successful baseline.",
            },
          ],
        };
      }
    },
  };
}
