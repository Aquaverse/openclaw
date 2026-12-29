import type { ScheduledCheck } from "./scheduled-query.js";
// Only translate plain lists with the same filters. Never replay shell syntax,
// gh api, implicit identities (@me), custom hosts or operations with side effects.
export function listQuery(command: string, check: ScheduledCheck) {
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
