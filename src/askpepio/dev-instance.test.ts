import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { openDevInstance, saveDevCredential } from "./dev-instance.js";
import { deviceId } from "./enterprise-login.js";

it("binds the dev reporter to one workspace and sends only run metadata", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ap-report-"));
  const owner = { id: "first", secret: randomBytes(32).toString("hex") };
  const accounts = "https://accounts.example.test";
  const device = await deviceId(root, true);
  const fetchMock = vi.fn(async (url: URL, init: RequestInit) => {
    if (url.pathname === "/v1/auth/refresh") {
      return Response.json({ access_token: "only-first" });
    }
    if (url.pathname === "/v1/auth/logout") {
      return Response.json({});
    }
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer only-first");
    return Response.json({ state: "active" });
  });
  vi.stubGlobal("fetch", fetchMock);
  try {
    await saveDevCredential(root, owner.secret, accounts, owner.id, "private-refresh");
    expect((await readFile(path.join(root, "dev-session"))).includes("private-refresh")).toBe(
      false,
    );
    await expect(openDevInstance(root, accounts, { ...owner, id: "second" })).rejects.toThrow();
    await expect(openDevInstance(root, "https://other.example.test", owner)).rejects.toThrow();
    const session = await openDevInstance(root, accounts, owner);
    if (!session) {
      throw new Error("Missing session");
    }
    try {
      const run = { jobId: "task", runAtMs: 1000, summary: "private" };
      session.record({ ...run, action: "started" });
      session.record({ ...run, action: "finished", durationMs: 1000, status: "ok" });
      session.start(vi.fn());
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
      const [url, init] = fetchMock.mock.calls[2];
      expect(url.pathname).toBe("/v1/instances/task-runs");
      expect(JSON.parse(String(init.body))).toEqual({
        device_id: device,
        runs: [
          {
            run_id: "task:1000",
            kind: "user_automation",
            started_at: new Date(1000).toISOString(),
            ended_at: new Date(2000).toISOString(),
            status: "ok",
          },
        ],
      });
      await session.logout();
      expect(fetchMock.mock.calls.at(-1)?.[0].pathname).toBe("/v1/auth/logout");
      expect(await openDevInstance(root, accounts, owner)).toBeUndefined();
    } finally {
      session.stop();
    }
  } finally {
    vi.unstubAllGlobals();
    await rm(root, { force: true, recursive: true });
  }
});

it("excludes maintenance and non-run events from the desktop automation feed", async () => {
  const { createWorkspaceCronLifecycle } = await import("./cron-login-pending.js");
  const { toCronBroadcastEvent } = await import("../gateway/server-cron-plugin-job.js");
  const lifecycle = createWorkspaceCronLifecycle({}, "fixture");
  const job = {
    id: "test",
    name: "test",
    enabled: true,
    createdAtMs: 1,
    updatedAtMs: 1,
    schedule: { kind: "every", everyMs: 60000 },
    sessionTarget: "isolated",
    wakeMode: "now",
    payload: { kind: "agentTurn", message: "fixture" },
    state: {},
  } as const;
  const event = { action: "started", jobId: job.id, job, runAtMs: 123 } as const;
  expect(toCronBroadcastEvent(event, lifecycle.userRun(event, job)).userAutomation).toBe(true);
  expect(
    lifecycle.userRun(event, { ...job, declarationKey: "memory-core:memory-dreaming-promotion" }),
  ).toBe(false);
  expect(lifecycle.userRun({ ...event, action: "scheduled" }, job)).toBe(false);
});
