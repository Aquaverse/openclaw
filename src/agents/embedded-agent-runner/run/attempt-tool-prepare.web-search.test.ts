import path from "node:path";
import { afterAll, afterEach, assert, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { awaitGateBeforeSettlement, createDeferred } from "../../../../test/helpers/promise.js";
import { replaceSessionEntry } from "../../../config/sessions/session-accessor.entry.js";
import { SessionWorkStartInvalidatedError } from "../../../config/sessions/work-start-error.js";
import type { OpenClawConfig } from "../../../config/types.openclaw.js";
import { DEFAULT_PROACTIVE_PROMPT } from "../../../cron/default-proactive-prompt.js";
import { createScheduledCheck } from "../../../cron/scheduled-query.js";
import * as automation from "../../../infra/agent-run-registry.automation.js";
import { setPluginToolMeta } from "../../../plugins/tool-metadata.js";
import {
  createOpenClawTestState,
  type OpenClawTestState,
} from "../../../test-utils/openclaw-test-state.js";
import { expectCollected } from "../../../test-utils/retention.js";
import {
  createAdmittedRunOperatorAuthority,
  prepareSystemAgentRunAdmission,
} from "../../admitted-run-context.js";
import { wrapToolWithBeforeToolCallHook } from "../../agent-tools.before-tool-call.js";
import type { AnyAgentTool } from "../../agent-tools.types.js";
import { markCodeModePermissionChangeResult } from "../../code-mode-permission-change.js";
import { createStubTool } from "../../test-helpers/agent-tool-stubs.js";
import { makeProviderModelFixture } from "../../test-helpers/provider-model-fixture.js";
import { createAttemptSetupFixture } from "./attempt-setup.test-support.js";
import { getHoisted, resetEmbeddedAttemptHarness } from "./attempt-spawn-workspace.test-support.js";
import { prepareEmbeddedAttemptToolCatalog } from "./attempt-tool-catalog.js";
import { prepareEmbeddedAttemptToolBase } from "./attempt-tool-prepare.js";
import type { EmbeddedRunAttemptInternalParams } from "./internal-params.js";

const { createOpenClawCodingToolsMock: codingTools } = getHoisted();
beforeEach(() => resetEmbeddedAttemptHarness());
afterEach(() => vi.restoreAllMocks());

async function createFixture(
  overrides: Partial<EmbeddedRunAttemptInternalParams> = {},
  authority?: Parameters<typeof prepareSystemAgentRunAdmission>[5],
  runAbortController = new AbortController(),
  observeAttempt: (
    attempt: EmbeddedRunAttemptInternalParams,
  ) => EmbeddedRunAttemptInternalParams = (attempt) => attempt,
) {
  await using resources = new AsyncDisposableStack();
  const config = overrides.config ?? { tools: { codeMode: false, toolSearch: { enabled: false } } };
  const admission = prepareSystemAgentRunAdmission(
    config,
    overrides.runId ?? "attribution",
    "main",
    "test",
    undefined,
    authority,
  );
  resources.defer(() => admission.close());
  const provider = overrides.provider ?? "anthropic";
  const native = provider === "openai";
  const attempt = {
    config,
    runId: "attribution",
    sessionId: "attribution",
    sessionKey: "agent:main:attribution",
    modelId: "test-model",
    authProfileId: "selected-search-profile",
    provider,
    model: makeProviderModelFixture({
      id: "test-model",
      provider,
      api: native ? "openai-responses" : "anthropic-messages",
      baseUrl: native ? "https://api.openai.com/v1" : "https://api.anthropic.com",
    }),
    authProfileStore: { version: 1, profiles: {} },
    admittedRunContext: await admission.admit("embedded"),
    ...overrides,
  } as EmbeddedRunAttemptInternalParams;
  const result = await prepareEmbeddedAttemptToolBase({
    attempt: observeAttempt(attempt),
    agentDir: attempt.agentDir ?? "/tmp/attribution-agent",
    setup: createAttemptSetupFixture({ sandboxSessionKey: attempt.sessionKey! }),
    markCoreToolStage: () => {},
    onYield: async () => {},
    runAbortController,
    runTrace: { traceId: "1234567890abcdef1234567890abcdef" },
    skillUsagePaths: [],
    skillsSnapshot: undefined,
    codeModeSkills: [],
    toolSearchCatalogExecutor: async () => ({ content: [], details: {} }),
  });
  resources.defer(() => result.toolSurfaceRuntime.cleanup());
  resources.defer(() => result.releaseTools("test-complete"));
  const lifetime = resources.move();
  return { attempt, result, admission, [Symbol.asyncDispose]: () => lifetime.disposeAsync() };
}

let state: OpenClawTestState;
let storePath: string;
const dashboardSessionKey = "agent:main:dashboard:search-guidance";
const childSessionKey = "agent:main:dashboard:search-denied-child";

beforeAll(async () => {
  state = await createOpenClawTestState({
    label: "prepared-search-guidance",
    scenario: "minimal",
  });
  storePath = path.join(state.sessionsDir(), "sessions.json");
  await replaceSessionEntry(
    { storePath, sessionKey: dashboardSessionKey },
    { sessionId: "search-guidance", updatedAt: 1 },
  );
  await replaceSessionEntry(
    { storePath, sessionKey: childSessionKey },
    {
      sessionId: "search-denied-child",
      updatedAt: 1,
      spawnDepth: 1,
      spawnedBy: dashboardSessionKey,
      inheritedToolPolicyVersion: 1,
      inheritedToolDeny: ["web_search"],
    },
  );
});
afterAll(async () => await state?.cleanup());

it.each(["completion", "permission change"] as const)(
  "retained %s signals release the retiring run without changing cancellation",
  async (outcome) => {
    class RetiringRun {
      settle(result: Awaited<ReturnType<typeof prepareEmbeddedAttemptToolBase>>) {
        return outcome === "completion"
          ? result.releaseTools("completion")
          : result.refreshPermissionMode(null, () => {});
      }
    }
    const retained = await (async () => {
      await using fixture = await createFixture();
      const signal = fixture.result.toolAbortSignal;
      let reasonAtAbort: unknown;
      signal.addEventListener("abort", () => (reasonAtAbort = signal.reason), { once: true });
      const run = new RetiringRun();
      await run.settle(fixture.result);
      return { signal, reasonAtAbort, run: new WeakRef(run) };
    })();
    // Error matchers can materialize the lazy stack and hide the retained caller.
    await expectCollected(retained.run);
    expect(retained.signal.aborted).toBe(true);
    expect(retained.signal.reason).toBe(retained.reasonAtAbort);
    if (outcome === "completion") {
      expect(retained.signal.reason).toBeInstanceOf(DOMException);
      expect(retained.signal.reason).toHaveProperty("name", "AbortError");
    } else {
      const details = { status: "failed", code: "aborted", error: "original failure" };
      markCodeModePermissionChangeResult(details, retained.signal);
      expect(details.error).toContain("Permission change interrupted this Code Mode program.");
    }
  },
);

it("prepares tools without enumerating unrelated attempt state", async () => {
  const enumerate = vi.fn((target: EmbeddedRunAttemptInternalParams) => Reflect.ownKeys(target));
  codingTools.mockReturnValue([createStubTool("read")]);
  await using fixture = await createFixture(
    {},
    undefined,
    undefined,
    (attempt) => new Proxy(attempt, { ownKeys: enumerate }),
  );
  expect(fixture.result.toolsRaw.map((tool) => tool.name)).toEqual(["read"]);
  expect(codingTools).toHaveBeenCalledTimes(1);
  expect(enumerate).not.toHaveBeenCalled();
});

it.each(
  (["built-in", "catalog"] as const).flatMap((surface) =>
    (["retired source", "capture invalidated"] as const).map((outcome) => ({ surface, outcome })),
  ),
)(
  "aborts $surface tools before parameter preparation or effects ($outcome)",
  async ({ surface, outcome }) => {
    const authority = createAdmittedRunOperatorAuthority({
      profileId: "reviewer-caller",
      scopes: [],
      assertCurrent() {},
    });
    const skillsSnapshot = {
      prompt: "",
      skills: [
        {
          name: "autoreview",
          source: { filePath: "/managed/autoreview/SKILL.md", fileHost: "gateway" as const },
        },
      ],
    };
    const entered = createDeferred();
    const baseline = createDeferred();
    const runAbortController = new AbortController();
    const failure = new SessionWorkStartInvalidatedError("capture invalidated");
    const prepare = vi.fn(async (params: unknown) => params);
    const execute = vi.fn(async () => ({ content: [], details: {} }));
    const fixtureTool: AnyAgentTool = {
      ...createStubTool("write"),
      prepareBeforeToolCallParams: prepare,
      execute,
    };
    let pending: ReturnType<AnyAgentTool["execute"]> | undefined;
    // Built-ins must use the factory-forwarded callback, not the catalog hook path.
    codingTools.mockImplementation((options) =>
      surface === "built-in"
        ? [
            wrapToolWithBeforeToolCallHook(fixtureTool, {
              awaitSessionDiffBaseline: options?.awaitSessionDiffBaseline,
            }),
          ]
        : [],
    );
    await using fixture = await createFixture(
      {
        skillsSnapshot,
        awaitSessionDiffBaseline: async () => {
          entered.resolve();
          await baseline.promise;
        },
      },
      authority,
      runAbortController,
    );
    const { result, admission } = fixture;
    try {
      const builtInOptions = codingTools.mock.calls[0]?.[0];
      expect(builtInOptions?.pluginExecutionAuthority).toBe(authority);
      expect(builtInOptions?.pluginExecutionSkillsSnapshot).toBe(skillsSnapshot);
      expect(() => builtInOptions?.assertInvocationCurrent?.()).not.toThrow();
      const tool =
        surface === "built-in"
          ? result.toolsRaw[0]
          : wrapToolWithBeforeToolCallHook(fixtureTool, result.toolHookContext);
      assert(tool);
      pending = tool.execute(`${surface}-attribution`, {});
      await awaitGateBeforeSettlement(
        entered.promise,
        pending,
        `${surface} tool bypassed attribution`,
      );
      expect([prepare.mock.calls, execute.mock.calls]).toEqual([[], []]);
      if (outcome === "retired source") {
        admission.close();
        baseline.resolve();
      } else {
        baseline.reject(failure);
      }
      await expect(pending).rejects.toThrow();
      expect(runAbortController.signal.aborted).toBe(true);
      expect(() => builtInOptions?.assertInvocationCurrent?.()).toThrow();
      if (outcome === "capture invalidated") {
        expect(runAbortController.signal.reason).toBe(failure);
      }
      expect([prepare.mock.calls, execute.mock.calls]).toEqual([[], []]);
    } finally {
      baseline.resolve();
      await pending?.catch(() => undefined);
    }
  },
);

it.each([
  { name: "ordinary unconfigured", expected: true },
  { name: "dashboard unconfigured", dashboard: true, expected: true },
  { name: "configured", configured: true, expected: false },
  { name: "policy denied", deny: true, expected: false },
  { name: "inherited dashboard policy denied", inheritedDeny: true, expected: false },
  { name: "globally disabled", disabled: true, expected: false },
  { name: "session disabled", sessionDisabled: true, expected: false },
  { name: "native OpenAI", native: true, expected: false, callable: true },
  { name: "native denied", native: true, deny: true, expected: false },
  { name: "native inherited denial", native: true, inheritedDeny: true, expected: false },
  { name: "native disabled", native: true, disabled: true, expected: false },
  { name: "native session disabled", native: true, sessionDisabled: true, expected: false },
  { name: "native runtime denied", native: true, runtimeDenied: true, expected: false },
  { name: "native execution denied", native: true, executionDenied: true, expected: false },
  { name: "native tools disabled", native: true, toolsDisabled: true, expected: false },
  { name: "native raw run", native: true, raw: true, expected: false },
])("keeps search guidance and admission truthful for $name on rebuild", async (scenario) => {
  const config: OpenClawConfig = {
    session: { store: storePath },
    tools: {
      codeMode: true,
      allow: ["web_search"],
      toolSearch: { enabled: false },
      ...(scenario.deny ? { deny: ["web_search"] } : {}),
      ...(scenario.disabled ? { web: { search: { enabled: false } } } : {}),
    },
  };
  codingTools.mockImplementation((options) => {
    options?.onWebSearchConfiguration?.(scenario.configured === true);
    return [];
  });
  // Invoke the real callback after dashboard metadata preparation, without a Gateway projection.
  await using fixture = await createFixture({
    config,
    runId: "search-guidance",
    sessionId: scenario.inheritedDeny ? "search-denied-child" : "search-guidance",
    sessionKey: scenario.inheritedDeny
      ? childSessionKey
      : scenario.dashboard
        ? dashboardSessionKey
        : "agent:main:search-guidance",
    agentDir: state.agentDir(),
    provider: scenario.native ? "openai" : "anthropic",
    toolsAllow: scenario.runtimeDenied ? ["exec"] : ["web_search", "exec"],
    toolExecutionAllow: scenario.executionDenied ? ["read"] : undefined,
    disableTools: scenario.toolsDisabled,
    modelRun: scenario.raw,
    toolOverrides: scenario.sessionDisabled ? { webSearch: false } : undefined,
  });
  const { result, attempt } = fixture;
  if (scenario.toolsDisabled || scenario.raw) {
    expect(codingTools).not.toHaveBeenCalled();
  } else {
    expect(codingTools.mock.calls[0]?.[0]?.modelAuthProfileId).toBe("selected-search-profile");
  }
  expect(result.webSearchUnconfigured).toBe(scenario.expected);
  const catalog = await prepareEmbeddedAttemptToolCatalog({
    attempt,
    setup: createAttemptSetupFixture({ sandboxSessionKey: attempt.sessionKey! }),
    preparedToolBase: result,
    bundleTools: { clientTools: undefined, uncompactedEffectiveTools: result.toolsRaw },
    abortSignal: result.toolAbortSignal,
    executeCodeModeTool: async () => ({ content: [], details: {} }),
  });
  expect(catalog.toolSearch.catalogToolCount).toBe(0);
  expect(catalog.toolSearchRunPlan.hasCallableTools).toBe(scenario.callable === true);
  if (scenario.callable) {
    expect(catalog.emptyExplicitToolAllowlistError).toBeNull();
    expect(catalog.toolSearchRunPlan.liveAllowedToolNames.has("web_search")).toBe(false);
  }
  // A disabled factory never reports configuration, so rebuild must clear the old fact.
  codingTools.mockImplementation(() => []);
  attempt.toolOverrides = { webSearch: false };
  await result.refreshPermissionMode(null, () => {});
  expect(result.webSearchUnconfigured).toBe(false);
  catalog.refreshTools(() => {});
  expect(catalog.toolSearchRunPlan.hasCallableTools).toBe(false);
});

it.each([
  [DEFAULT_PROACTIVE_PROMPT, true, false],
  [DEFAULT_PROACTIVE_PROMPT + "\nAutomation scratch (revision 1):\ncheck calendar", true, true],
  [DEFAULT_PROACTIVE_PROMPT + "\nPending session notices:\ncheck", true, true],
  ["只读，通过 exec 运行 gh issue list", false, false],
  ["只读，通过 exec 运行 gh issue list 并发送邮件", false, true],
  ["只读，通过 exec 运行 gh issue list，使用 MCP", false, true],
  ["只读，通过 exec 运行 gh issue list", true, true],
  ["read-only gh pr list", false, false],
  ["只读，查询 GitHub team/project 的 issues", false, false],
  ["read-only GitHub issue search and Slack notification", false, true],
] as const)(
  "selects channel and web discovery for %s (maintenance %s)",
  async (goal, maintenance, full) => {
    // Import after the workspace harness installs its MCP transport stub.
    const mcp = await import("../../agent-bundle-mcp-tools.js");
    const acquire = vi.spyOn(mcp, "acquireSessionMcpRuntime");
    vi.spyOn(automation, "getScheduledCheck").mockReturnValue(createScheduledCheck(goal, false));
    codingTools.mockReturnValue([createStubTool("exec")]);
    await using fixture = await createFixture({
      prompt: `[cron:job heartbeat-main] ${goal}\nCurrent time: now`,
      toolsAllow: ["*"],
      inputProvenance: {
        kind: "internal_system",
        sourceTool: "cron_execution",
        jobId: "job",
        runId: "attribution",
        ...(maintenance ? { maintenance: true } : {}),
      },
    });
    const discovery = fixture.result.mcpDiscovery.take();
    expect(Boolean(discovery)).toBe(full);
    await discovery;
    expect(acquire).toHaveBeenCalledTimes(full ? 1 : 0);
    expect(codingTools.mock.calls[0]?.[0]?.webSearchEnabled).toBe(full);
    expect(codingTools.mock.calls[0]?.[0]?.toolConstructionPlan?.includeChannelTools).toBe(full);
    expect(fixture.result.toolsRaw.length).toBeGreaterThan(0);
  },
);

it.each([
  [
    "请仅使用已连接的 GitHub Personal 账号，调用 github_read 和 github_search，读取 org/repo 的 Issue #347。禁止使用 gh 命令或其他替代方式。",
    false,
  ],
  ["List GitHub issues for org/repo", false],
  ["查询 GitHub issue，再发到 Slack", true],
  ["查询 GitHub issue，使用 MCP", true],
  ["查询 GitHub issue 并写入表格", true],
  ["继续上次的工作", true],
  ["请只回复「对话正常」，不要调用工具。", false],
  ["只做文字分析，不调用工具、不写表、不发信。周计划是否完成？", false],
  ["仅根据对话回答一句，不使用工具。", false, "direct"],
  ["Do not use any tools. Summarize this draft.", false],
  ["不调用工具会有什么影响？", true],
  ["不调用工具的固定回复测试。请只回复：中文测试通过🙂", false],
  ["不调用工具的固定回复测试。但请查询今天的天气", true],
  ["不使用工具，改为使用 Slack 插件", true],
  ["请解释“不使用工具”是什么意思。", true],
  ["不要调用工具。", true, "heartbeat"],
  ["不需要参考图片或调用工具。只回答 21 加 16 的结果。", false],
  ["hello!", false],
  ["hello!", true, "heartbeat"],
  ["hello, check Slack", true],
  ["请只回复邮件，不要调用工具以外的服务", true],
  ["List GitHub issues for org/repo", true, "heartbeat"],
  ["List GitHub issues for org/repo", true, "missing"],
] as const)("selects chat MCP discovery for %s (full %s, %s)", async (prompt, full, mode) => {
  const mcp = await import("../../agent-bundle-mcp-tools.js");
  const acquire = vi.spyOn(mcp, "acquireSessionMcpRuntime");
  const readers = ["github_read", "github_search"].map((name) => createStubTool(name));
  for (const reader of readers) {
    setPluginToolMeta(reader, {
      pluginId: mode === "missing" ? "other" : "github",
      optional: false,
    });
  }
  codingTools.mockReturnValue(readers);
  await using fixture = await createFixture({
    prompt,
    toolsAllow: ["*"],
    trigger: mode === "heartbeat" ? "cron" : "user",
    inputProvenance:
      mode === "heartbeat"
        ? { kind: "internal_system", sourceTool: "cron_execution", maintenance: true }
        : mode === "direct"
          ? undefined
          : { kind: "external_user" },
  });
  await fixture.result.mcpDiscovery.take();
  expect(acquire).toHaveBeenCalledTimes(full ? 1 : 0);
  expect(codingTools.mock.calls[0]?.[0]?.toolConstructionPlan?.includeChannelTools).toBe(true);
});

it.each([
  ["只读查询 Gmail 最近的邮件，列出主题", true, true],
  ["Check Gmail for unread messages", true, true],
  [
    "只读查询 Gmail 收件箱里最新的一封邮件，只回复收到的日期，不展示内容，不标记已读，不发送或修改邮件。",
    true,
    true,
  ],
  [
    "仅用 gmail_accounts 和 gmail_search 只读核实 Gmail 收件箱最近24小时是否有 GitHub 通知（in:inbox newer_than:1d from:github.com）。禁止使用其他邮箱或工具，不得写入、发送或标记已读。仅回答有、没有或无法核实。",
    true,
    true,
  ],
  ["查询来自 alex@gmail.com 的邮件", true, false],
  ["查询 Gmail 和企业邮箱的邮件", true, false],
  ["查询 Gmail 并回复发件人", true, false],
  [
    'Search Gmail from:notifications@github.com subject:"Slack and Drive", do not send or delete.',
    true,
    true,
  ],
  ["查询 Gmail 来自 GitHub 的通知邮件，不要发送、删除、回复或标记已读，不要访问网页。", true, true],
  ["查询 Gmail from:github.com 并写入表格", true, false],
  ["查下 Gmail 最近邮件，不要发送邮件", true, true],
  ["查询 Gmail 主题包含“Slack 通知”的未读邮件", true, true],
  ["查询 Gmail 主题包含“Slack 通知”的未读邮件，转发到 Slack", true, false],
  ["查询 Gmail 收件箱", false, false],
  ["查询 Gmail 并发送邮件", true, false],
  ["查一下 Gmail 然后搜索网页", true, false],
  ["Search Gmail and Slack", true, false],
  ["使用 MCP 查询 Gmail", true, false],
  ["继续查 Gmail", true, false],
] as const)("scopes Gmail discovery: %s", async (prompt, connected, skip) => {
  const mcp = await import("../../agent-bundle-mcp-tools.js");
  const acquire = vi.spyOn(mcp, "acquireSessionMcpRuntime");
  const readers = ["gmail_accounts", "gmail_search", "gmail_read"].map((name) =>
    createStubTool(name),
  );
  for (const reader of readers) {
    setPluginToolMeta(reader, {
      pluginId: connected ? "google-workspace" : "other",
      optional: false,
    });
  }
  const other = createStubTool("email_search");
  codingTools.mockReturnValue([...readers, other]);
  await using fixture = await createFixture({
    prompt,
    toolsAllow: ["*"],
    trigger: "user",
    inputProvenance: { kind: "external_user" },
  });
  await fixture.result.mcpDiscovery.take();
  expect(acquire).toHaveBeenCalledTimes(skip ? 0 : 1);
  const mail = fixture.result.toolsRaw.find((tool) => tool.name === "email_search")!;
  const result = await mail.execute("lookup", {});
  if (skip) {
    expect(result.details).toMatchObject({ gated: true });
  } else {
    expect(mail.execute).toBe(other.execute);
  }
  if (connected) {
    expect(codingTools.mock.calls[0]?.[0]?.webSearchEnabled).toBe(!skip);
  }
});
