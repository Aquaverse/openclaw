import { parseRetryAfterHeadersSeconds } from "@openclaw/ai/internal/retry-after";
import { sleepWithAbort } from "../infra/backoff.js";
import type { ScheduledModelRequest } from "../llm/model-transport-context.js";
import { responseLogIds } from "./provider-request-header-redaction.js";
import { fetchWithProviderHttpGuard } from "./provider-transport-dispatcher-pool.js";

// Retry only a buffered inference request that failed before any model output.
// Never replay the agent turn, transcript, tool batch, or a provider-hosted action.
export async function retryScheduledCompletion(params: {
  scheduled: ScheduledModelRequest;
  result: Awaited<ReturnType<typeof fetchWithProviderHttpGuard>>;
  guarded: Parameters<typeof fetchWithProviderHttpGuard>[0];
  api: string;
  signal?: AbortSignal;
  startedAt: number;
  diagnosticContext: string;
  log: { warn(message: string): void; info(message: string): void };
}) {
  const { scheduled, result, guarded, signal, diagnosticContext, log } = params;
  const { check } = scheduled;
  const elapsedMs = Date.now() - params.startedAt;
  const body = guarded.init?.body;
  const headers = result.response.headers;
  const delayMs = Math.max(
    2000,
    (parseRetryAfterHeadersSeconds(headers, Date.now(), 504) ?? 0) * 1000,
  );
  const safe =
    !check.replayUnsafe &&
    check.retry === "available" &&
    params.api === "openai-completions" &&
    guarded.init?.method?.toUpperCase() === "POST" &&
    URL.parse(guarded.url)?.pathname.endsWith("/chat/completions") &&
    result.finalUrl === guarded.url &&
    (typeof body === "string" || body instanceof Uint8Array);
  const retry =
    safe &&
    !check.modelRetried &&
    !signal?.aborted &&
    headers.get("x-should-retry") !== "false" &&
    delayMs <= 30000 &&
    (guarded.timeoutMs === undefined || guarded.timeoutMs - elapsedMs > delayMs + 1000);
  check.modelTimeout = !safe ? "unsafe" : check.modelRetried ? "exhausted" : "deferred";
  const ids = responseLogIds(result.response, guarded.url, guarded.init?.headers);
  log.warn(
    `[cron-model] status=504 elapsedMs=${elapsedMs} calls=${check.calls} retry=${retry ? "request" : check.modelTimeout} delayMs=${retry ? delayMs : 0} ${ids}${diagnosticContext}`,
  );
  if (!retry) {
    return result;
  }
  check.modelRetried = true;
  try {
    await result.response.body?.cancel();
  } finally {
    await result.release();
  }
  check.modelTimeout = undefined;
  await sleepWithAbort(delayMs, signal);
  signal?.throwIfAborted();
  scheduled.assertCurrent();
  const next = await fetchWithProviderHttpGuard({
    ...guarded,
    signal,
    beforeRequest: () => {
      scheduled.assertCurrent();
      guarded.beforeRequest?.();
    },
  });
  check.modelTimeout = next.response.status === 504 ? "exhausted" : undefined;
  log.info(
    `[cron-model] retry=1 status=${next.response.status} elapsedMs=${Date.now() - params.startedAt}${diagnosticContext}`,
  );
  return next;
}
