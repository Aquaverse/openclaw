import os from "node:os";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import type { CronEvent } from "../cron/types.js";
import { isConnectorTransportFailure } from "../infra/net/connector-proxy.js";
import { VERSION } from "../version.js";

type Route = "heartbeat" | "alert-schedules" | "task-runs";
type Run = { run_id: string; status: string; started_at: string; ended_at?: string; kind: string };
export type InstanceSnapshot = () => Promise<{
  language: string;
  timezone: string;
  plans: unknown[];
}>;
export const invalidSession = new Error("Session no longer authorized");

function runSummary(event: CronEvent): Run | undefined {
  const { action, jobId, runAtMs, durationMs, status } = event;
  if (!runAtMs || !Number.isSafeInteger(runAtMs) || runAtMs <= 0 || runAtMs > 8.64e15) {
    return;
  }
  const run_id = jobId + ":" + runAtMs;
  if (run_id.length > 254) {
    return;
  }
  const base = { run_id, kind: "user_automation", started_at: new Date(runAtMs).toISOString() };
  if (action === "started") {
    return { ...base, status: "running" };
  }
  if (
    action !== "finished" ||
    !status ||
    !["ok", "error", "cancelled", "failed", "timeout"].includes(status) ||
    durationMs == null ||
    !Number.isSafeInteger(durationMs) ||
    durationMs < 0 ||
    runAtMs + durationMs > 8.64e15
  ) {
    return;
  }
  return { ...base, status, ended_at: new Date(runAtMs + durationMs).toISOString() };
}

// One owner per authenticated scheduler. A slow plan read or task upload must
// never delay a heartbeat. Each channel has at most one request in flight.
export function createInstanceReporter(options: {
  device: string;
  request: (route: Route, body: object, signal: AbortSignal, retry?: boolean) => Promise<Response>;
  retryHeartbeat?: boolean;
  current?: () => boolean;
  snapshot?: InstanceSnapshot;
}) {
  const lifetime = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let syncTimer: NodeJS.Timeout | undefined;
  let started = false;
  let active = false;
  let seq = 0;
  let revision = 0;
  let uploaded: string | undefined;
  let reading = false;
  let dirty = false;
  let sending = false;
  const runs = new Map<string, Run>();

  function stop() {
    lifetime.abort();
    clearTimeout(timer);
    clearTimeout(syncTimer);
    runs.clear();
  }
  function current() {
    return !lifetime.signal.aborted && (options.current?.() ?? true);
  }
  const failures = new Map<string, number>();
  function warn(route: string, reason: string, start = Date.now()) {
    const now = Date.now();
    const last = failures.get(route);
    if (last != null && now >= last && now - last < 600_000) {
      return;
    }
    failures.set(route, now);
    console.warn(`[AskPepio] Instance ${route} failed reason=${reason} elapsedMs=${now - start}`);
  }
  async function post(route: Route, data: object): Promise<unknown> {
    const body = { device_id: options.device, ...data };
    const startedAt = Date.now();
    let retry = false;
    for (;;) {
      if (!current()) {
        throw new Error("Reporting stopped");
      }
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]);
      let reply: Response | undefined;
      try {
        reply = await options.request(route, body, signal, retry);
        if (!reply.ok) {
          await reply.body?.cancel();
          throw new Error("Instance request failed");
        }
        const result: unknown = await reply.json();
        if (
          route === "heartbeat" &&
          (!isRecord(result) || (result.state !== "active" && result.state !== "revoked"))
        ) {
          throw new Error("Invalid heartbeat response");
        }
        failures.delete(route);
        return result;
      } catch (error) {
        if (!current() || error === invalidSession) {
          throw error;
        }
        const transport = signal.aborted || isConnectorTransportFailure(error);
        const httpError = reply && !reply.ok;
        // The server counts each sequence once even if the first response was lost.
        if (!retry && options.retryHeartbeat && route === "heartbeat" && !httpError && transport) {
          retry = true;
          continue;
        }
        const reason =
          reply && !reply.ok
            ? "http-" + reply.status
            : signal.aborted
              ? "timeout"
              : transport
                ? "network"
                : "request-or-response";
        warn(route, reason + (retry ? "-retried" : ""), startedAt);
        throw error;
      }
    }
  }
  function changed() {
    if (!options.snapshot || !active || lifetime.signal.aborted) {
      return;
    }
    dirty = true;
    if (!reading && !syncTimer) {
      syncTimer = setTimeout(() => void sync(), 150).unref();
    }
  }
  async function sync() {
    syncTimer = undefined;
    if (!options.snapshot || !current()) {
      return;
    }
    reading = true;
    dirty = false;
    try {
      const snapshot = await options.snapshot();
      const key = JSON.stringify(snapshot);
      if (key !== uploaded && !dirty) {
        revision = Math.max(Date.now(), revision + 1);
        // A lost response may have committed. Re-send even a rollback.
        uploaded = undefined;
        await post("alert-schedules", { revision, ...snapshot });
        uploaded = key;
      }
    } catch {
      if (current()) {
        warn("alert-schedules", "snapshot");
      }
    } finally {
      reading = false;
      if (dirty) {
        changed();
      }
    }
  }
  async function flush() {
    if (sending || !active || !runs.size || lifetime.signal.aborted) {
      return;
    }
    sending = true;
    try {
      while (!lifetime.signal.aborted && runs.size) {
        const batch = [...runs.values()].slice(0, 100);
        await post("task-runs", { runs: batch });
        for (const row of batch) {
          // A finish can replace an in-flight start for the same occurrence.
          if (runs.get(row.run_id) === row) {
            runs.delete(row.run_id);
          }
        }
      }
    } catch {
      if (current()) {
        warn("task-runs", "upload");
      }
    } finally {
      sending = false;
    }
  }
  async function beat(revoked: (receipt?: string) => void) {
    let delay = 60;
    try {
      seq = Math.max(Date.now(), seq + 1);
      const reply = await post("heartbeat", {
        seq,
        machine: os.hostname().slice(0, 254),
        os: (os.platform() + " " + os.release()).slice(0, 80),
        agent_version: VERSION.slice(0, 80),
        runtime: "ready",
      });
      if (!isRecord(reply) || !current()) {
        return;
      }
      if (reply.state === "revoked") {
        revoked(typeof reply.logout_receipt === "string" ? reply.logout_receipt : undefined);
        stop();
        return;
      }
      if (reply.state === "active") {
        active = true;
        if (typeof reply.next_heartbeat_seconds === "number") {
          delay = Math.max(10, Math.min(300, reply.next_heartbeat_seconds));
        }
        changed();
        void flush();
      }
    } catch (error) {
      if (current()) {
        if (error === invalidSession) {
          stop();
          revoked();
        } else {
          warn("heartbeat", "unavailable");
        }
      }
    } finally {
      if (current()) {
        // macOS may pause relative timers during sleep. Catch up once, never replay missed beats.
        const due = Date.now() + delay * 1000;
        function schedule() {
          const remaining = due - Date.now();
          if (remaining <= 0 || remaining > delay * 1000) {
            void beat(revoked);
            return;
          }
          timer = setTimeout(schedule, Math.min(remaining, 10000)).unref();
        }
        schedule();
      }
    }
  }
  return {
    start(revoked: (receipt?: string) => void) {
      if (!started && current()) {
        started = true;
        void beat(revoked);
      }
    },
    stop,
    changed,
    record(event: CronEvent) {
      if (lifetime.signal.aborted) {
        return;
      }
      if (event.status === "skipped") {
        runs.delete(event.jobId + ":" + event.runAtMs);
        return;
      }
      const row = runSummary(event);
      if (!row || (row.status === "running" && runs.has(row.run_id))) {
        return;
      }
      if (!runs.has(row.run_id) && runs.size >= 1000) {
        warn("task-runs", "queue-full");
        return;
      }
      runs.set(row.run_id, row);
      void flush();
    },
  };
}
