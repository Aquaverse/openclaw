import "./isolated-agent.mocks.js";
import assert from "node:assert/strict";
import path from "node:path";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  createTestContext,
  endTool,
} from "../agents/embedded-agent-subscribe.handlers.tools.test-support.js";
import { runEmbeddedAgent } from "../agents/embedded-agent.js";
import type { ReplyPayload } from "../auto-reply/types.js";
import { setRuntimeConfigSnapshot } from "../config/config.js";
import type { SessionEntry } from "../config/sessions/types.js";
import { createAutomationResultRecorder } from "../infra/agent-run-registry.automation.js";
import {
  peekSystemEventEntries,
  peekSystemEvents,
  resetSystemEventsForTest,
} from "../infra/system-events.js";
import { normalizeSessionDeliveryState } from "../utils/delivery-context.shared.js";
import { createCliDeps, mockAgentPayloads } from "./isolated-agent.delivery.test-helpers.js";
import { runCronIsolatedAgentTurn } from "./isolated-agent.js";
import {
  makeCfg,
  makeJob,
  withTempCronHome,
  writeSessionStoreEntries,
} from "./isolated-agent.test-harness.js";
import { setupIsolatedAgentTurnMocks } from "./isolated-agent.test-setup.js";
import { TEST_SCHEDULED_OCCURRENCE } from "./scheduled-occurrence.test-support.js";

async function announce(
  payloads: ReplyPayload[],
  options: {
    message?: string;
    duringRun?: (runId: string) => Promise<void>;
    gateway?: NonNullable<Parameters<typeof makeCfg>[2]>["gateway"];
    entries?: Record<string, SessionEntry>;
    delivery?: { mode: "announce"; channel: "last" | "telegram"; to?: string };
  } = {},
) {
  return withTempCronHome(async (home) => {
    const storePath = path.join(home, ".openclaw", "sessions", "sessions.json");
    const cfg = makeCfg(home, storePath, options.gateway ? { gateway: options.gateway } : {});
    setRuntimeConfigSnapshot(cfg);
    await writeSessionStoreEntries(home, options.entries ?? {});
    const deps = createCliDeps();
    mockAgentPayloads(payloads);
    const original = vi.mocked(runEmbeddedAgent).getMockImplementation();
    const duringRun = options.duringRun;
    if (original && duringRun) {
      vi.mocked(runEmbeddedAgent).mockImplementationOnce(async (params) => {
        await duringRun(params.runId);
        return original(params);
      });
    }
    const result = await runCronIsolatedAgentTurn({
      occurrence: TEST_SCHEDULED_OCCURRENCE,
      deliveryAttemptFence: null,
      cfg,
      deps,
      job: {
        ...makeJob({ kind: "agentTurn", message: options.message ?? "do it" }),
        delivery: options.delivery ?? { mode: "announce", channel: "telegram", to: "123" },
      },
      message: options.message ?? "do it",
      sessionKey: "cron:job-1",
      lane: "cron",
    });
    return { result, deps };
  });
}

function reset() {
  setupIsolatedAgentTurnMocks();
  resetSystemEventsForTest();
}
beforeAll(async () => {
  reset();
  await announce([{ text: "warm runtime" }]);
});
beforeEach(reset);

it("adds the exact run-session inspection link only to the final visible payload", async () => {
  const { result, deps } = await announce(
    [
      { text: "first cron update", mediaUrl: "https://example.com/report.png" },
      { text: "final cron summary" },
    ],
    { gateway: { publicOrigin: "https://control.example", controlUi: { basePath: "/console" } } },
  );
  expect(result).toMatchObject({ status: "ok", delivered: true });
  const sessionKey = result.sessionKey;
  assert(typeof sessionKey === "string", "expected a cron run session key");
  expect(sessionKey).toMatch(/^agent:main:cron:job-1:run:/);
  const finalText = `final cron summary\n[Inspect run](https://control.example/console/chat/main/${sessionKey.replace(/^agent:main:/, "").replaceAll(":", "/")})`;
  expect(deps.telegram).toHaveBeenNthCalledWith(1, "123", "first cron update", expect.any(Object));
  expect(deps.telegram).toHaveBeenNthCalledWith(2, "123", finalText, expect.any(Object));
  expect(deps.telegram).toHaveBeenCalledTimes(2);
  expect(peekSystemEvents("agent:main:main")).toEqual([]);
  expect(peekSystemEvents("agent:main:global")).toEqual([]);
  expect(peekSystemEventEntries("agent:other:global")).toEqual([]);
});

it("does not turn a silent reply into an inspection-link announcement", async () => {
  const { result, deps } = await announce([{ text: "NO_REPLY" }], {
    gateway: { publicOrigin: "https://control.example" },
  });
  expect(result.status).toBe("ok");
  expect(result.delivered).toBeFalsy();
  expect(deps.telegram).not.toHaveBeenCalled();
});

it("refuses keyless delivery inherited from another conversation's shared main bucket", async () => {
  // #91613: main.lastTo belongs to whichever conversation last wrote the shared bucket.
  const { result, deps } = await announce([{ text: "implicit cron digest" }], {
    delivery: { mode: "announce", channel: "last" },
    entries: {
      "agent:main:main": {
        sessionId: "main-session",
        updatedAt: Date.now(),
        delivery: normalizeSessionDeliveryState({ context: { channel: "telegram", to: "123" } }),
      },
    },
  });
  expect(result).toMatchObject({ status: "ok", delivered: false });
  expect(result.error).toBeUndefined();
  expect(result.deliveryState?.status).toBe("not-delivered");
  expect(result.deliveryError).toContain("shared agent-main session bucket");
  expect(deps.telegram).not.toHaveBeenCalled();
  expect(peekSystemEvents("agent:main:main")).toStrictEqual([]);
});

it("does not announce an instruction acknowledgement as scheduled work", async () => {
  const { result, deps } = await announce([
    { text: "收到，后续我会按更新后的 AskPepio 规范执行。" },
  ]);
  expect(result.status).toBe("error");
  expect(result.error).toContain("acknowledged");
  expect(deps.telegram).not.toHaveBeenCalled();
});

it.each(["NO_REPLY", "没有新的待办事项。", "**收到，后续我会按照最新的 AskPepio 规范执行。**"])(
  "refuses an unverified GitHub check (%s)",
  async (text) => {
    const { result, deps } = await announce([{ text }], {
      message:
        "检查 GitHub 分配给我的 issue，执行 gh issue list --repo team/project，没变化时 NO_REPLY",
    });
    expect(result.status).toBe("error");
    expect(result.result).toBeUndefined();
    expect(deps.telegram).not.toHaveBeenCalled();
  },
);

it("requires a fresh tool result before accepting quiet checks, including subsequent runs", async () => {
  const message = "检查收件箱，没有变化则 NO_REPLY";
  const { result, deps } = await announce([{ text: "NO_REPLY" }], {
    message,
    duringRun: async (runId) => {
      const record = createAutomationResultRecorder(runId, "job-1");
      expect(() => record({ outcome: "no_change" })).toThrow("lookup");
      const { ctx } = createTestContext();
      ctx.params.runId = runId;
      await endTool(ctx, {
        toolCallId: "mail1",
        toolName: "email_search",
        result: { content: [], details: { ok: true } },
      });
      record({ outcome: "no_change" });
    },
  });
  expect(result).toMatchObject({ status: "ok", result: { outcome: "no_change" } });
  expect(deps.telegram).not.toHaveBeenCalled();
  expect((await announce([{ text: "NO_REPLY" }], { message })).result.status).toBe("error");
});

it("delivers a recorded blocker after a failed read without claiming success", async () => {
  const blocked = { outcome: "blocked", summary: "查询受阻，未更新基线。" };
  const { result, deps } = await announce([{ text: blocked.summary }], {
    message: "检查收件箱",
    duringRun: async (runId) => {
      const { ctx } = createTestContext();
      ctx.params.runId = runId;
      await endTool(ctx, {
        toolCallId: "mail-failed",
        toolName: "email_search",
        result: { content: [], details: { ok: false } },
      });
      const record = createAutomationResultRecorder(runId, "job-1");
      expect(() => record({ outcome: "no_change" })).toThrow("lookup");
      record(blocked);
    },
  });
  expect(result).toMatchObject({ status: "ok", result: blocked });
  expect(deps.telegram).toHaveBeenCalledOnce();
});
