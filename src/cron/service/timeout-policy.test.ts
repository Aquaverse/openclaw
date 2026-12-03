import { describe, expect, it } from "vitest";
import type { CronJob } from "../types.js";
import { describeCronJobExecutionTimeout, resolveCronJobTimeoutMs } from "./timeout-policy.js";

function makeJob(payload: CronJob["payload"]): CronJob {
  const sessionTarget = payload.kind === "agentTurn" ? "isolated" : "main";
  return {
    id: "job-1",
    name: "job",
    createdAtMs: 0,
    updatedAtMs: 0,
    enabled: true,
    schedule: { kind: "every", everyMs: 60_000 },
    sessionTarget,
    wakeMode: "next-heartbeat",
    payload,
    state: {},
  };
}

describe("timeout-policy", () => {
  it("uses a 20-minute default for agent turns without an explicit timeout", () => {
    expect(resolveCronJobTimeoutMs(makeJob({ kind: "agentTurn", message: "hi" }))).toBe(
      20 * 60_000,
    );
  });

  it("disables timeout when timeoutSeconds <= 0", () => {
    const timeout = resolveCronJobTimeoutMs(
      makeJob({ kind: "agentTurn", message: "hi", timeoutSeconds: 0 }),
    );
    expect(timeout).toBeUndefined();
  });

  it("explains how to recover from a saved short agent-turn timeout", () => {
    const message = describeCronJobExecutionTimeout(
      makeJob({ kind: "agentTurn", message: "hi", timeoutSeconds: 300 }),
      "cron: job execution timed out (last phase: model-call-started)",
    );
    expect(message).toContain("saved 300-second timeout");
    expect(message).toContain("Clear Timeout");
    expect(message).toContain("20-minute default");
    expect(message).toContain("do not immediately retry");
  });

  it("does not mislabel setup timeouts or the default agent-turn ceiling", () => {
    const shortJob = makeJob({ kind: "agentTurn", message: "hi", timeoutSeconds: 300 });
    const setup = "cron: isolated agent setup timed out before runner start";
    expect(describeCronJobExecutionTimeout(shortJob, setup)).toBe(setup);

    const defaultJob = makeJob({ kind: "agentTurn", message: "hi" });
    const execution = "cron: job execution timed out";
    expect(describeCronJobExecutionTimeout(defaultJob, execution)).toBe(execution);
  });
});
