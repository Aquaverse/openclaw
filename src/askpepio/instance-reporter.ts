import os from "node:os";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import type { CronEvent } from "../cron/types.js";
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
  request: (route: Route, body: object, signal: AbortSignal) => Promise<Response>;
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
  async function post(route: Route, data: object): Promise<unknown> {
    if (!current()) {
      throw new Error("Reporting stopped");
    }
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]);
    const reply = await options.request(route, { device_id: options.device, ...data }, signal);
    if (!reply.ok) {
      await reply.body?.cancel();
      throw new Error("Instance request failed");
    }
    return reply.json();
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
        console.warn("[AskPepio] Schedule report failed. Retrying on the next heartbeat.");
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
        console.warn("[AskPepio] Task report failed. Retrying on the next heartbeat.");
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
          console.warn("[AskPepio] Instance reporting unavailable.");
        }
      }
    } finally {
      if (current()) {
        timer = setTimeout(() => void beat(revoked), delay * 1000).unref();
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
        console.warn("[AskPepio] Instance task report queue full.");
        return;
      }
      runs.set(row.run_id, row);
      void flush();
    },
  };
}
