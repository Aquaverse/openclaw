/**
 * Terminal-reason classification for plugin approvals that the Gateway answers
 * immediately. Kept separate from the large before_tool_call e2e file: the
 * line-cap ratchet treats that file as frozen, and these cases are a coherent
 * module of their own (how a `decision: null` is reported to the plugin).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDiagnosticEventsForTest } from "../infra/diagnostic-events.js";
import { resetDiagnosticRunActivityForTest } from "../logging/diagnostic-run-activity.js";
import { resetDiagnosticSessionStateForTest } from "../logging/diagnostic-session-state.js";
import type { PluginHookBeforeToolCallResult } from "../plugins/hook-before-tool-call-result.js";
import { getGlobalHookRunner } from "../plugins/hook-runner-global.js";
import { createHookRunner, type HookRunner } from "../plugins/hooks.js";
import { createEmptyPluginRegistry } from "../plugins/registry-empty.js";
import { setActivePluginRegistry } from "../plugins/runtime.js";
import { runBeforeToolCallHook } from "./agent-tools.before-tool-call.js";
import { callGatewayTool } from "./tools/gateway.js";

vi.mock("../plugins/hook-runner-global.js", async () => {
  const actual = await vi.importActual<typeof import("../plugins/hook-runner-global.js")>(
    "../plugins/hook-runner-global.js",
  );
  return {
    ...actual,
    getGlobalHookRunner: vi.fn(actual.getGlobalHookRunner),
  };
});
vi.mock("./tools/gateway.js", () => ({ callGatewayTool: vi.fn() }));

const mockGetGlobalHookRunner = vi.mocked(getGlobalHookRunner);
const mockCallGateway = vi.mocked(callGatewayTool);
const hookRunnerGlobalStateKey = Symbol.for("openclaw.plugins.hook-runner-global-state");

type TestHookRunner = HookRunner & {
  hasHooks: ReturnType<typeof vi.fn<HookRunner["hasHooks"]>>;
  runBeforeToolCall: ReturnType<typeof vi.fn<HookRunner["runBeforeToolCall"]>>;
};

function setGlobalHookRunnerForTest(hookRunner: HookRunner | null): void {
  const globalState = globalThis as Record<
    symbol,
    { hookRunner: HookRunner | null; registry?: unknown } | undefined
  >;
  if (!globalState[hookRunnerGlobalStateKey]) {
    globalState[hookRunnerGlobalStateKey] = { hookRunner: null, registry: null };
  }
  globalState[hookRunnerGlobalStateKey].hookRunner = hookRunner;
}

function createTestHookRunner(): TestHookRunner {
  return {
    ...createHookRunner(createEmptyPluginRegistry()),
    hasHooks: vi.fn<HookRunner["hasHooks"]>(),
    runBeforeToolCall: vi.fn<HookRunner["runBeforeToolCall"]>(),
  };
}

describe("before_tool_call approval terminal reasons", () => {
  let hookRunner: TestHookRunner;

  beforeEach(() => {
    resetDiagnosticSessionStateForTest();
    resetDiagnosticEventsForTest();
    hookRunner = createTestHookRunner();
    hookRunner.hasHooks.mockImplementation((hookName) => hookName === "before_tool_call");
    mockGetGlobalHookRunner.mockReturnValue(hookRunner);
    setGlobalHookRunnerForTest(hookRunner);
    mockCallGateway.mockReset();
    setActivePluginRegistry(createEmptyPluginRegistry());
  });

  afterEach(() => {
    resetDiagnosticRunActivityForTest();
    setGlobalHookRunnerForTest(null);
    mockGetGlobalHookRunner.mockReset();
    mockGetGlobalHookRunner.mockImplementation(() => null);
  });

  const run = async (
    response: Record<string, unknown>,
    onResolution: NonNullable<PluginHookBeforeToolCallResult["requireApproval"]>["onResolution"],
  ) => {
    hookRunner.runBeforeToolCall.mockResolvedValue({
      requireApproval: {
        title: "Approval",
        description: "Review tool execution",
        onResolution,
      } satisfies NonNullable<PluginHookBeforeToolCallResult["requireApproval"]>,
    });
    mockCallGateway.mockResolvedValueOnce(response);
    return await runBeforeToolCallHook({
      toolName: "bash",
      params: {},
      ctx: { agentId: "main", sessionKey: "main" },
    });
  };

  it.each(["gmail_search", "google_drive_files_list"])(
    "blocks %s on denial and forwards reviewer-only detail",
    async (toolName) => {
      hookRunner.runBeforeToolCall.mockResolvedValue({
        requireApproval: {
          title: "Search",
          description: "o***@example.test",
          detail: "subject:Report",
          allowedDecisions: ["allow-once", "deny"],
        },
      });
      mockCallGateway.mockResolvedValueOnce({ id: "search", decision: "deny" });
      const result = await runBeforeToolCallHook({
        toolName,
        params: {},
        ctx: { agentId: "main", sessionKey: "main" },
      });
      expect(result.blocked).toBe(true);
      expect(mockCallGateway.mock.calls[0]?.[2]).toMatchObject({
        detail: "subject:Report",
        allowedDecisions: ["allow-once", "deny"],
      });
    },
  );

  it.each([
    {
      label: "no approval route",
      response: { id: "server-id-immediate", decision: null, terminalReason: "no-route" },
      reason: "Plugin approval unavailable (no approval route)",
      resolution: "cancelled",
    },
    {
      label: "an approval client timed out",
      response: { id: "server-id-immediate", decision: null, terminalReason: "timeout" },
      reason: "Approval timed out",
      resolution: "timeout",
    },
  ])("blocks with the terminal reason when $label", async ({ response, reason, resolution }) => {
    const onResolution = vi.fn();
    const result = await run(response, onResolution);

    expect(result.blocked).toBe(true);
    expect(result).toHaveProperty("reason", reason);
    expect(onResolution).toHaveBeenCalledWith(resolution);
    expect(mockCallGateway.mock.calls.map(([method]) => method)).toEqual([
      "plugin.approval.request",
    ]);
  });
});
