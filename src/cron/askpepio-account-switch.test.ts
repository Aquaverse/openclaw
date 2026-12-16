import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { selectDevWorkspace } from "../askpepio/dev-account-storage.js";
import { withOpenClawTestState } from "../test-utils/openclaw-test-state.js";
import { readCronRunHistoryPageForTests } from "./run-history.test-support.js";
import { cronTestDeps, cronTestInput } from "./service.fixture-builders.test-support.js";
import { CronService } from "./service.js";
import { cronStoreKey } from "./store/key.js";

it("restores the returning user's schedules and results without running the other workspace", async () =>
  withOpenClawTestState({ label: "cron-account-switch" }, async (state) => {
    const root = state.statePath("legacy");
    const a = randomUUID();
    const b = randomUUID();
    const ids = new Map<string, string>();
    for (const user of [a, b, a]) {
      const { env } = await selectDevWorkspace(root, user, { OPENCLAW_STATE_DIR: root });
      const storePath = path.join(env.OPENCLAW_STATE_DIR!, "cron", "jobs.json");
      const history = () =>
        readCronRunHistoryPageForTests({ storeKey: cronStoreKey(storePath) }).entries;
      const run = vi.fn(async () => ({ status: "ok" as const, summary: user }));
      const cron = new CronService(cronTestDeps({ storePath, runIsolatedAgentJob: run }));
      try {
        await cron.start();
        const prior = ids.get(user);
        expect(history().map((row) => row.summary)).toEqual(prior ? [user] : []);
        if (!prior) {
          expect(await cron.list({ includeDisabled: true })).toHaveLength(0);
          const job = await cron.add(
            cronTestInput({ name: "Daily report", delivery: { mode: "none" } }),
          );
          ids.set(user, job.id);
          await cron.add(cronTestInput({ name: "Paused report", enabled: false }));
        }
        const [active] = await cron.list();
        expect(active?.id).toBe(ids.get(user));
        const otherJob = ids.get(user === a ? b : a);
        if (otherJob) {
          expect(await cron.readJob(otherJob)).toBeFalsy();
          await expect(cron.run(otherJob, "force")).rejects.toThrow("unknown cron job id");
          expect(run).not.toHaveBeenCalled();
        }
        expect(await cron.list({ includeDisabled: true })).toHaveLength(2);
        await cron.run(active!.id, "force");
        expect(run).toHaveBeenCalledOnce();
        expect(history().map((row) => row.summary)).toEqual(prior ? [user, user] : [user]);
      } finally {
        cron.stop();
        await cron.waitForIdle();
      }
    }
  }));
