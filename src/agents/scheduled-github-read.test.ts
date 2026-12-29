import { Type } from "typebox";
import { expect, it, vi } from "vitest";
import { createScheduledCheck } from "../cron/scheduled-query.js";
import { resolveSystemHttpsProxy } from "../infra/net/connector-proxy.js";
import { applyScheduledGitHubProxy, withScheduledGitHubRead } from "./scheduled-github-read.js";
import { createToolSearchTools } from "./tool-search.js";
import type { AnyAgentTool } from "./tools/common.js";

vi.mock("../infra/net/connector-proxy.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../infra/net/connector-proxy.js")>()),
  resolveSystemHttpsProxy: vi.fn(),
}));
const command =
  "gh issue list --repo team/project --state open --assignee alice --limit 1000 --json number,title,url,labels,updatedAt,assignees";
function setup(goal = command) {
  const check = createScheduledCheck(goal, false);
  const failure = {
    content: [],
    details: {
      status: "completed",
      exitCode: 1,
      aggregated: "api.github.com: connection reset by peer",
    },
  };
  const execute = vi.fn<AnyAgentTool["execute"]>().mockResolvedValue(failure);
  const tool: AnyAgentTool = {
    name: "exec",
    label: "exec",
    description: "exec",
    parameters: Type.Object({}),
    execute,
  };
  const search = vi.fn<AnyAgentTool["execute"]>().mockResolvedValue({
    content: [{ type: "text", text: "fixture-match" }],
    details: { nextPage: null },
  });
  const id = "openclaw:github:github_search";
  const name = "github_search";
  const tools = createToolSearchTools({
    catalogRef: {
      current: {
        counterScope: "test",
        searchCount: 0,
        describeCount: 0,
        callCount: 0,
        entries: [
          {
            name,
            id,
            source: "openclaw",
            sourceName: "github",
            description: name,
            tool: { ...tool, name, execute: search },
            parameters: tool.parameters,
          },
        ],
      },
    },
  });
  const dispatch = tools.find((t) => t.name === "dispatch_action");
  const current = vi.fn(() => true);
  const wrapped = withScheduledGitHubRead(tool, check, current, () =>
    dispatch ? { id, dispatch } : undefined,
  );
  return { wrapped, execute, search, current, failure, check };
}
it("dispatches a scoped search via the active catalog after gh reset, preserving the failed exit", async () => {
  const { wrapped, execute, search, failure } = setup();
  const result = await wrapped.execute("call", { command });
  expect(execute).toHaveBeenCalledOnce();
  expect(search.mock.calls[0]?.[1]).toEqual({
    repository: "team/project",
    state: "open",
    assignee: "alice",
    kind: "issue",
    page: 1,
  });
  expect(JSON.stringify(result.content)).toContain("fixture-match");
  expect(result.details).toEqual(failure.details);
});
it("uses the configured system route without overriding existing routes or proxy exclusions", async () => {
  const { check } = setup();
  vi.mocked(resolveSystemHttpsProxy).mockResolvedValueOnce("http://localhost:8888");
  const env: NodeJS.ProcessEnv = {};
  await applyScheduledGitHubProxy(command, check, { NO_PROXY: "github.com" });
  await applyScheduledGitHubProxy(command, check, { HTTPS_PROXY: "http://localhost:9999" });
  await applyScheduledGitHubProxy(command, check, env);
  expect(env.HTTPS_PROXY).toBe("http://localhost:8888");
  expect(resolveSystemHttpsProxy).toHaveBeenCalledOnce();
});
it.each([
  command + " && mail someone",
  command + " --search private",
  command.replace("alice", "@me"),
  command.replace("team/project", "elsewhere/project"),
  "gh issue close 1",
  "gh api -X POST /repos/team/project",
])("never replays %s", async (cmd) => {
  const { wrapped, execute, search } = setup();
  await wrapped.execute("call", { command: cmd });
  expect(execute).toHaveBeenCalledOnce();
  expect(search).not.toHaveBeenCalled();
});
it("respects exclusive methods and expired run ownership", async () => {
  const first = setup("只能使用 gh " + command);
  await first.wrapped.execute("call", { command });
  expect(first.search).not.toHaveBeenCalled();
  const second = setup();
  second.current.mockReturnValue(false);
  await second.wrapped.execute("call", { command });
  expect(second.search).not.toHaveBeenCalled();
});
it("routes a legacy read-only list through the live catalog before starting any shell", async () => {
  const { wrapped, execute, search } = setup("只读，检查 GitHub，通过 exec 运行 " + command);
  const result = await wrapped.execute("call", { command });
  expect(search).toHaveBeenCalledOnce();
  expect(execute).not.toHaveBeenCalled();
  expect(JSON.stringify(result.content)).toContain("fixture-match");
});
it("does not substitute a connector for an exclusive absolute gh path", async () => {
  const { wrapped, search } = setup("只读，仅用 /opt/homebrew/bin/gh " + command);
  await wrapped.execute("call", { command });
  expect(search).not.toHaveBeenCalled();
});
