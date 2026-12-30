import { AsyncContext } from "../shared/async-context.js";

export type ScheduledModelRequest = {
  check: import("../cron/scheduled-query.js").ScheduledCheck;
  assertCurrent: () => void;
};

type ModelTransportContext = {
  sessionKey?: string;
  runId?: string;
  requestId: string;
  startedAtMs?: number;
  /** Shared by SDK attempts of this logical call only. */
  connectRetried?: boolean;
  disableConnectRetry?: boolean;
  scheduled?: ScheduledModelRequest;
  priority?: "interactive" | "background";
  onRateLimitWait?: (retryAt: number) => () => void;
};

// Retained process-wide transport hosts must read context entered by later SDK module copies.
const modelTransportContext = new AsyncContext<ModelTransportContext>(
  Symbol.for("openclaw.modelTransportContext"),
);

export function withModelTransportContext<T>(context: ModelTransportContext, run: () => T): T {
  return modelTransportContext.run(context, run);
}

export function getModelTransportContext(): ModelTransportContext | undefined {
  return modelTransportContext.getStore();
}

export function formatModelTransportContext(
  requestIdLabel: "requestId" | "clientRequestId" = "requestId",
): string {
  const context = modelTransportContext.getStore();
  return context
    ? ` sessionKey=${JSON.stringify(context.sessionKey ?? "unknown")} runId=${JSON.stringify(context.runId ?? "unknown")} ${requestIdLabel}=${JSON.stringify(context.requestId)} requestNumber=${context.requestId.slice(context.requestId.lastIndexOf(":") + 1)}`
    : "";
}
