import { afterEach, expect, it, vi } from "vitest";
import { createScheduledCheck } from "../cron/scheduled-query.js";
import { withModelTransportContext } from "../llm/model-transport-context.js";
import {
  buildGuardedModelFetch,
  fetchWithSsrFGuardMock,
  installProviderTransportFetchTestHooks,
} from "./provider-transport-fetch.test-harness.js";
import { makeProviderModelFixture } from "./test-helpers/provider-model-fixture.js";

installProviderTransportFetchTestHooks();
afterEach(() => {
  vi.useRealTimers();
});
const model = makeProviderModelFixture<"openai-completions">({
  provider: "vllm",
  api: "openai-completions",
  id: "test-model",
  baseUrl: "https://example.org/v1",
});
const url = model.baseUrl + "/chat/completions";
const body = JSON.stringify({
  stream: true,
  messages: [{ role: "tool", content: "result", tool_call_id: "fixture" }],
});
function setup(headers?: HeadersInit) {
  const check = createScheduledCheck("check github", false);
  const assertCurrent = vi.fn();
  const release = vi.fn(async () => {});
  fetchWithSsrFGuardMock.mockResolvedValueOnce({
    response: new Response("timeout", { status: 504, headers }),
    finalUrl: url,
    release,
  });
  const run = (signal?: AbortSignal) =>
    withModelTransportContext(
      { runId: "cron-test", requestId: "test:model:2", scheduled: { check, assertCurrent } },
      () => buildGuardedModelFetch(model, 120000)(url, { method: "POST", body, signal }),
    );
  return { check, run, assertCurrent, release };
}
it("retries only the failed completion after reads, retaining the exact tool results", async () => {
  vi.useFakeTimers();
  const { check, run, release, assertCurrent } = setup();
  check.calls = 2;
  fetchWithSsrFGuardMock.mockResolvedValueOnce({
    response: new Response("data: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    }),
    finalUrl: url,
    release: async () => {},
  });
  const response = run();
  await vi.advanceTimersByTimeAsync(3000);
  expect((await response).status).toBe(200);
  expect(fetchWithSsrFGuardMock).toHaveBeenCalledTimes(2);
  expect(fetchWithSsrFGuardMock.mock.calls.map(([options]) => options.init.body)).toEqual([
    body,
    body,
  ]);
  expect(assertCurrent).toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
  expect(check.modelTimeout).toBeUndefined();
});
it("never replays a write, restart or expired invocation", async () => {
  const { check, run } = setup();
  check.replayUnsafe = true;
  expect((await run()).status).toBe(504);
  expect(fetchWithSsrFGuardMock).toHaveBeenCalledOnce();
  expect(check.modelTimeout).toBe("unsafe");
});
it("rechecks ownership after backoff before sending any bytes", async () => {
  vi.useFakeTimers();
  const { run, assertCurrent } = setup();
  const rejected = expect(run()).rejects.toThrow("account changed");
  await vi.advanceTimersByTimeAsync(1);
  assertCurrent.mockImplementation(() => {
    throw new Error("account changed");
  });
  await vi.advanceTimersByTimeAsync(3000);
  await rejected;
  expect(fetchWithSsrFGuardMock).toHaveBeenCalledOnce();
});
it("stops after the second 504 and disables SDK retries", async () => {
  vi.useFakeTimers();
  const { check, run } = setup();
  fetchWithSsrFGuardMock.mockResolvedValueOnce({
    response: new Response("timeout", { status: 504 }),
    finalUrl: url,
    release: async () => {},
  });
  const response = run();
  await vi.advanceTimersByTimeAsync(3000);
  expect((await response).headers.get("x-should-retry")).toBe("false");
  expect(check.modelTimeout).toBe("exhausted");
  expect(fetchWithSsrFGuardMock).toHaveBeenCalledTimes(2);
});
it("does not retry an interrupted occurrence", async () => {
  const { check, run } = setup();
  check.retry = "restart";
  expect((await run()).status).toBe(504);
  expect(fetchWithSsrFGuardMock).toHaveBeenCalledOnce();
});
it("leaves ordinary chat and heartbeat transport policy alone", async () => {
  setup();
  const response = await buildGuardedModelFetch(model, 120000)(url, { method: "POST", body });
  expect(response.status).toBe(504);
  expect(fetchWithSsrFGuardMock).toHaveBeenCalledOnce();
});

it("respects a longer provider cooldown rather than sending early", async () => {
  const { run, check } = setup({ "retry-after": "120" });
  expect((await run()).status).toBe(504);
  expect(check.modelTimeout).toBe("deferred");
  expect(fetchWithSsrFGuardMock).toHaveBeenCalledOnce();
});
it("cancels during backoff without reopening a request", async () => {
  vi.useFakeTimers();
  const { run } = setup();
  const abort = new AbortController();
  const pending = expect(run(abort.signal)).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(100);
  abort.abort();
  await pending;
  expect(fetchWithSsrFGuardMock).toHaveBeenCalledOnce();
});
