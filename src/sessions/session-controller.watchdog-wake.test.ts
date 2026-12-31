import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createReplyOperation } from "./session-controller.operation.js";
import { testing } from "./session-controller.test-support.js";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  testing.resetSessionControllerForTest();
  vi.useRealTimers();
});

function pendingResponse(wakeMs = 940_000) {
  const operation = createReplyOperation({
    sessionKey: "agent:main:dashboard:wake",
    sessionId: "wake",
    resetTriggered: false,
  });
  operation.setPhase("running");
  const cancel = vi.fn(() => operation.complete());
  const recoverStalledModelCall = vi.fn(() => false);
  operation.attachBackend({ kind: "embedded", cancel, recoverStalledModelCall });
  const attempt = operation.watchdog.attachAttempt({ assertCurrent() {} });
  const endRequest = attempt.beginRequest({ requestTimeoutMs: 360_000, deadlineAtMs: 360_000 });
  // Advance wall time without running the watchdog or dispatching network callbacks.
  vi.setSystemTime(wakeMs);
  return { operation, attempt, cancel, recoverStalledModelCall, endRequest };
}

it.each([389_000, 940_000])(
  "lets queued model progress settle on wake at %i ms",
  async (wakeMs) => {
    const { operation, attempt, cancel, recoverStalledModelCall, endRequest } =
      pendingResponse(wakeMs);
    vi.setSystemTime(Date.now() + 1_000);
    await operation.watchdog.tick();
    expect(attempt.progressModel("response")).toBe(true);
    endRequest();
    vi.setSystemTime(Date.now() + 1_000);
    await operation.watchdog.tick();
    expect(recoverStalledModelCall).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    operation.complete();
  },
);

it("still stops a silent request on the next tick without resetting its budget", async () => {
  const { operation, cancel, recoverStalledModelCall } = pendingResponse();
  vi.setSystemTime(Date.now() + 1_000);
  await operation.watchdog.tick();
  expect(recoverStalledModelCall).not.toHaveBeenCalled();
  vi.setSystemTime(Date.now() + 1_000);
  await operation.watchdog.tick();
  expect(recoverStalledModelCall).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
  expect(operation.result).toMatchObject({ kind: "failed", code: "run_stalled" });
});

it("enforces an expired execution deadline immediately even on wake", async () => {
  const { operation, attempt, cancel, recoverStalledModelCall } = pendingResponse();
  attempt.setExecutionDeadline(600_000);
  vi.setSystemTime(Date.now() + 1_000);
  await operation.watchdog.tick();
  expect(cancel).toHaveBeenCalledOnce();
  expect(recoverStalledModelCall).not.toHaveBeenCalled();
});
