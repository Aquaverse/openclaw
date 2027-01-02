import { afterEach, expect, it, vi } from "vitest";
import { createScheduledCheck } from "../cron/scheduled-query.js";
import { withModelTransportContext } from "../llm/model-transport-context.js";
import { setLoggerOverride } from "../logging/logger.js";
import { createDiagnosticLogRecordCapture } from "../logging/test-helpers/diagnostic-log-capture.js";
import { attachProviderAuthAuthority } from "../plugins/provider-auth-authority.js";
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
it("keeps both safe IDs from the initial 504 when a scheduled retry succeeds", async () => {
  const capture = createDiagnosticLogRecordCapture();
  setLoggerOverride({ level: "info", consoleLevel: "silent" });
  try {
    vi.useFakeTimers();
    const requestId = crypto.randomUUID();
    const callId = crypto.randomUUID();
    const { run } = setup({ "x-request-id": requestId, "x-litellm-call-id": callId });
    fetchWithSsrFGuardMock.mockResolvedValueOnce({
      response: new Response("data: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      }),
      finalUrl: url,
      release: async () => {},
    });
    const pending = run();
    await vi.advanceTimersByTimeAsync(3000);
    const response = await pending;
    expect(response.status).toBe(200);
    await response.text();
    vi.useRealTimers();
    await capture.flush();
    const line = capture.records.find((record) =>
      record.message.includes("[cron-model] status=504"),
    )?.message;
    expect(line).toContain(`httpRequestId=${requestId}`);
    expect(line).toContain(`litellmCallId=${callId}`);
  } finally {
    capture.cleanup();
    setLoggerOverride(null);
  }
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

const connectFailure = () =>
  new TypeError("fetch failed", {
    cause: Object.assign(new Error("connection timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" }),
  });

it.each(["interactive", "scheduled"])(
  "reconnects only the buffered continuation in %s after a slow tool",
  async (mode) => {
    vi.useFakeTimers();
    const check = createScheduledCheck("fetch updates", false);
    check.calls = 3;
    check.replayUnsafe = true;
    const assertCurrent = vi.fn();
    const run = buildGuardedModelFetch(attachProviderAuthAuthority(model, assertCurrent), 120000);
    fetchWithSsrFGuardMock.mockRejectedValueOnce(connectFailure()).mockResolvedValueOnce({
      response: new Response("data: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      }),
      finalUrl: url,
      release: async () => {},
    });
    const context = {
      runId: "long-turn",
      requestId: "long-turn:model:10",
      scheduled: mode === "scheduled" ? { check, assertCurrent } : undefined,
    };
    await vi.advanceTimersByTimeAsync(900000);
    const pending = withModelTransportContext(context, () => run(url, { method: "POST", body }));
    await vi.advanceTimersByTimeAsync(1500);
    expect((await pending).status).toBe(200);
    expect(fetchWithSsrFGuardMock.mock.calls.map(([opts]) => opts.init.body)).toEqual([body, body]);
    expect(check.replayUnsafe).toBe(true);
    expect(assertCurrent.mock.calls.length).toBeGreaterThan(1);
  },
);

it("stops the pending reconnect on account change", async () => {
  vi.useFakeTimers();
  const assertCurrent = vi.fn();
  const run = buildGuardedModelFetch(attachProviderAuthAuthority(model, assertCurrent), 120000);
  fetchWithSsrFGuardMock.mockRejectedValueOnce(connectFailure());
  const pending = withModelTransportContext({ runId: "switch", requestId: "switch:model:2" }, () =>
    run(url, { method: "POST", body }),
  );
  const rejected = expect(pending).rejects.toThrow("account changed");
  await vi.advanceTimersByTimeAsync(1);
  assertCurrent.mockImplementation(() => {
    throw new Error("account changed");
  });
  await vi.advanceTimersByTimeAsync(1500);
  await rejected;
  expect(fetchWithSsrFGuardMock).toHaveBeenCalledOnce();
});

it.each(["reset", "aborted", "unowned", "exhausted", "disabled", "redirected"])(
  "does not reopen a %s request",
  async (kind) => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const run = buildGuardedModelFetch(
      kind === "unowned" ? model : attachProviderAuthAuthority(model, vi.fn()),
      120000,
    );
    const failure =
      kind === "reset"
        ? Object.assign(new Error("reset"), { code: "ECONNRESET" })
        : connectFailure();
    fetchWithSsrFGuardMock.mockImplementationOnce(async (opts) => {
      opts.beforeRequest();
      if (kind === "redirected") {
        opts.beforeRequest();
      }
      throw failure;
    });
    const pending = withModelTransportContext(
      {
        runId: "attempt",
        requestId: "attempt:model:2",
        disableConnectRetry: kind === "disabled",
        connectRetried: kind === "exhausted",
      },
      () => run(url, { method: "POST", body, signal: abort.signal }),
    );
    const rejected = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1);
    if (kind === "aborted") {
      abort.abort();
    }
    await vi.advanceTimersByTimeAsync(2000);
    await rejected;
    expect(fetchWithSsrFGuardMock).toHaveBeenCalledOnce();
  },
);

it.each([false, true])(
  "limits pre-header socket recovery to safe scheduled requests (unsafe=%s)",
  async (unsafe) => {
    vi.useFakeTimers();
    const check = createScheduledCheck("check sheets", false);
    check.replayUnsafe = unsafe;
    const assertCurrent = vi.fn();
    const failure = new TypeError("fetch failed", {
      cause: Object.assign(new Error("closed"), { code: "UND_ERR_SOCKET" }),
    });
    fetchWithSsrFGuardMock.mockRejectedValueOnce(failure);
    if (!unsafe) {
      fetchWithSsrFGuardMock.mockResolvedValueOnce({
        response: new Response("ok"),
        finalUrl: url,
        release: async () => {},
      });
    }
    const pending = withModelTransportContext(
      { runId: "scheduled", requestId: "scheduled:model:9", scheduled: { check, assertCurrent } },
      () => buildGuardedModelFetch(model, 120000)(url, { method: "POST", body }),
    );
    const result = pending.catch((error) => error);
    await vi.advanceTimersByTimeAsync(2000);
    if (unsafe) {
      expect(await result).toBe(failure);
    } else {
      expect((await result).status).toBe(200);
      expect(assertCurrent).toHaveBeenCalled();
    }
    expect(fetchWithSsrFGuardMock.mock.calls.map(([opts]) => opts.init.body)).toEqual(
      unsafe ? [body] : [body, body],
    );
  },
);

it.each(["resume", "switched", "unsafe", "cancelled"])(
  "checks ownership before a post-sleep model reconnect (%s)",
  async (mode) => {
    vi.useFakeTimers();
    vi.stubEnv("OPENCLAW_LAUNCHD_LABEL", "ai.pepio");
    try {
      const check = createScheduledCheck("check github", false);
      check.calls = 1;
      const controller = new AbortController();
      check.replayUnsafe = mode === "unsafe";
      const assertCurrent = vi.fn(() => {
        if (mode === "switched") {
          throw new Error("retired account");
        }
      });
      fetchWithSsrFGuardMock.mockImplementationOnce(async () => {
        vi.setSystemTime(Date.now() + 3_020_000);
        if (mode === "cancelled") {
          controller.abort();
        }
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
        });
      });
      if (mode === "resume") {
        fetchWithSsrFGuardMock.mockResolvedValueOnce({
          response: new Response("ok"),
          finalUrl: url,
          release: async () => {},
        });
      }
      const pending = withModelTransportContext(
        { runId: "scheduled", requestId: "scheduled:model:2", scheduled: { check, assertCurrent } },
        () =>
          buildGuardedModelFetch(model, 120000)(url, {
            method: "POST",
            body,
            signal: controller.signal,
          }),
      ).catch((error) => error);
      await vi.advanceTimersByTimeAsync(2000);
      const result = await pending;
      if (mode === "resume") {
        expect(result.status).toBe(200);
        expect(check.modelRetried).toBe(true);
      } else if (mode === "switched") {
        expect(result.message).toContain("retired account");
      }
      expect(fetchWithSsrFGuardMock.mock.calls.map(([opts]) => opts.init.body)).toEqual(
        mode === "resume" ? [body, body] : [body],
      );
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
