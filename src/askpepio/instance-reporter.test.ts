import { afterEach, expect, it, vi } from "vitest";
import { createInstanceReporter } from "./instance-reporter.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const active = () => Response.json({ state: "active", next_heartbeat_seconds: 60 });
const empty = { language: "zh-CN", timezone: "Asia/Shanghai", plans: [] };
const run = {
  jobId: "job",
  runAtMs: 1750000000123,
  summary: "private result",
  error: "private error",
};

it("beats through a blocked plan read, coalesces changes and retries uncertain snapshots", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const read = Promise.withResolvers<typeof empty>();
  const snapshot = vi
    .fn()
    .mockImplementationOnce(() => read.promise)
    .mockResolvedValue(empty);
  const heartbeats: object[] = [];
  const uploads: object[] = [];
  const reporter = createInstanceReporter({
    device: "dev",
    snapshot,
    async request(route, data) {
      if (route === "heartbeat") {
        heartbeats.push(data);
      } else {
        uploads.push(data);
        if (uploads.length === 1) {
          throw new Error("lost reply");
        }
      }
      return active();
    },
  });
  const revoke = vi.fn();
  reporter.start(revoke);
  reporter.start(revoke);
  await vi.advanceTimersByTimeAsync(6 * 60_000);
  expect(heartbeats).toHaveLength(7);
  expect(snapshot).toHaveBeenCalledTimes(1);
  reporter.changed();
  reporter.changed();
  read.resolve(empty);
  await vi.advanceTimersByTimeAsync(250);
  expect(uploads).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(120000);
  expect(uploads).toHaveLength(2);
  expect(uploads[1]).toMatchObject({ device_id: "dev", ...empty });
  const [first, second] = uploads;
  if (!first || !second) {
    throw new Error("Expected two snapshots");
  }
  expect(Reflect.get(second, "revision")).toBeGreaterThan(Reflect.get(first, "revision"));
  expect(revoke).not.toHaveBeenCalled();
  reporter.stop();
  const count = heartbeats.length;
  await vi.advanceTimersByTimeAsync(300000);
  expect(heartbeats).toHaveLength(count);
});

it("serializes task starts and finishes and retries just the latest safe outcome", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const start = Promise.withResolvers<Response>();
  const uploads: object[] = [];
  const reporter = createInstanceReporter({
    device: "dev",
    async request(route, data) {
      if (route === "task-runs") {
        uploads.push(data);
        if (uploads.length === 1) {
          return start.promise;
        }
        if (uploads.length === 2) {
          return new Response("", { status: 503 });
        }
      }
      return active();
    },
  });
  reporter.start(vi.fn());
  await vi.advanceTimersByTimeAsync(1);
  reporter.record({ ...run, action: "finished", status: "ok", durationMs: -1 });
  reporter.record({ ...run, action: "finished", status: "skipped" });
  reporter.record({ ...run, action: "scheduled" });
  expect(uploads).toHaveLength(0);
  reporter.record({ ...run, action: "started" });
  reporter.record({ ...run, action: "finished", status: "error", durationMs: 120 });
  expect(uploads).toHaveLength(1);
  start.resolve(Response.json({}));
  await vi.advanceTimersByTimeAsync(120000);
  expect(uploads).toHaveLength(3);
  expect(uploads[0]).toMatchObject({ runs: [{ status: "running", run_id: "job:1750000000123" }] });
  expect(uploads[1]).toMatchObject({
    runs: [
      {
        status: "error",
        run_id: "job:1750000000123",
        ended_at: new Date(run.runAtMs + 120).toISOString(),
      },
    ],
  });
  expect(uploads[2]).toEqual(uploads[1]);
  expect(JSON.stringify(uploads)).not.toContain("private");
  reporter.stop();
});

it("does not lock a replacement login after HTTP denial or late revocation", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let current = true;
  const response = Promise.withResolvers<Response>();
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response("", { status: 401 }))
    .mockReturnValue(response.promise);
  const revoke = vi.fn();
  const reporter = createInstanceReporter({ device: "dev", request, current: () => current });
  reporter.start(revoke);
  await vi.advanceTimersByTimeAsync(60001);
  expect(request).toHaveBeenCalledTimes(2);
  current = false;
  response.resolve(Response.json({ state: "revoked" }));
  await vi.advanceTimersByTimeAsync(60001);
  expect(request).toHaveBeenCalledTimes(2);
  expect(revoke).not.toHaveBeenCalled();
  reporter.stop();
  expect(request.mock.calls[1]?.[2].aborted).toBe(true);
});

it("reuses the heartbeat sequence on transport retry and catches up once after sleep", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const request = vi
    .fn()
    .mockRejectedValueOnce(Object.assign(new Error("private"), { code: "ECONNRESET" }))
    .mockImplementation(active);
  const reporter = createInstanceReporter({ device: "dev", request, retryHeartbeat: true });
  reporter.start(vi.fn());
  await vi.advanceTimersByTimeAsync(1000);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1]?.[1]).toEqual(request.mock.calls[0]?.[1]);
  expect(request.mock.calls[1]?.[3]).toBe(true);
  vi.setSystemTime(Date.now() + 3600000);
  await vi.advanceTimersByTimeAsync(10000);
  expect(request).toHaveBeenCalledTimes(3);
  expect(warn).not.toHaveBeenCalled();
  reporter.stop();
});

it("limits failure diagnostics without retrying authorization failures", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const request = vi.fn(async () => new Response("private", { status: 403 }));
  const reporter = createInstanceReporter({ device: "dev", request, retryHeartbeat: true });
  reporter.start(vi.fn());
  await vi.advanceTimersByTimeAsync(180000);
  expect(request).toHaveBeenCalledTimes(4);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("403"));
  reporter.stop();
});
