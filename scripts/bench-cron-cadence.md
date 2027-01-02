# One-minute cron cadence (#269)

Measured on macOS on 2027-01-02 at revision `e033fe5871c` with Node 26.9.0.
Two independent processes ran the real GatewayScheduler and CronService with real timers and isolated temporary stores in parallel. S ran alone. A and B shared one scheduler, with B initially due 100 ms after A. The agent callback returned a local arithmetic result. Delivery was disabled. No model, external delivery, desktop sign-in or operator jobs were involved. Local development and tests ran concurrently.

## Results

Each series spans ten full intervals, including the initial firing as sample 0. All times below are in milliseconds. Delay measures actual start minus the scheduler plan recorded before the run. Drift measures actual start minus the initial plan plus its period offset, i.e. `start[n] - (plan[0] + 60000 * n)`. Duration is the service's reported run duration, separate from scheduling delay.

| Series | Starts | Delay median | Delay max | Drift median | Drift max | Duration median | Duration max | Missed | Duplicate |
| ------ | -----: | -----------: | --------: | -----------: | --------: | --------------: | -----------: | -----: | --------: |
| S      |     11 |            7 |        30 |           70 |       135 |              48 |           95 |      0 |         0 |
| A      |     11 |            8 |        14 |           37 |        87 |              62 |           92 |      0 |         0 |
| B      |     11 |            4 |      2004 |         2038 |      2060 |               9 |           16 |      0 |         0 |
| A + B  |     22 |          5.0 |      2004 |         82.5 |      2060 |            17.0 |           92 |      0 |         0 |

For each job, every expected minute bucket contained one finished run, with a distinct start and a continuous chain of scheduler plans. All three jobs were disabled and read back as disabled at the end.

B started 2,004 ms late on sample 1 and took 8 ms to execute. A had started 8 ms late and ran for 92 ms. The timing is consistent with the scheduler's two-second guard when rearming an already due timer (`src/cron/store/scheduler-actor.worker.ts`, `MIN_REFIRE_GAP_MS`). The sample lacks the exact rearm instant, so it cannot establish causality for this run or the earlier 2,058 ms report.

Every recorded next plan equaled the previous actual start plus 60,000 ms, as expected for successful fixed-interval jobs in `src/cron/service/jobs-scheduling.ts`. Delays therefore carry forward against the original anchor. A single long delay can leave a persistent offset without recurring every minute. No two-second service deadline was assumed. Confirm whether the requirement concerns elapsed intervals or alignment to a fixed wall clock before changing scheduling. Repeat on a packaged desktop Gateway with an idle machine and again under load before extrapolating.

## Run record

UTC on the measurement date. End is start plus reported duration.

| Job | Sample | Plan         | Start        | End          | Status | Delay | Drift | Duration |
| --- | -----: | ------------ | ------------ | ------------ | ------ | ----: | ----: | -------: |
| S   |      0 | 09:18:57.325 | 09:18:57.330 | 09:18:57.378 | ok     |     5 |     5 |       48 |
| S   |      1 | 09:19:57.330 | 09:19:57.357 | 09:19:57.452 | ok     |    27 |    32 |       95 |
| S   |      2 | 09:20:57.357 | 09:20:57.362 | 09:20:57.388 | ok     |     5 |    37 |       26 |
| S   |      3 | 09:21:57.362 | 09:21:57.363 | 09:21:57.375 | ok     |     1 |    38 |       12 |
| S   |      4 | 09:22:57.363 | 09:22:57.365 | 09:22:57.390 | ok     |     2 |    40 |       25 |
| S   |      5 | 09:23:57.365 | 09:23:57.395 | 09:23:57.485 | ok     |    30 |    70 |       90 |
| S   |      6 | 09:24:57.395 | 09:24:57.401 | 09:24:57.430 | ok     |     6 |    76 |       29 |
| S   |      7 | 09:25:57.401 | 09:25:57.422 | 09:25:57.484 | ok     |    21 |    97 |       62 |
| S   |      8 | 09:26:57.422 | 09:26:57.435 | 09:26:57.489 | ok     |    13 |   110 |       54 |
| S   |      9 | 09:27:57.435 | 09:27:57.442 | 09:27:57.484 | ok     |     7 |   117 |       42 |
| S   |     10 | 09:28:57.442 | 09:28:57.460 | 09:28:57.509 | ok     |    18 |   135 |       49 |
| A   |      0 | 09:18:57.076 | 09:18:57.084 | 09:18:57.148 | ok     |     8 |     8 |       64 |
| A   |      1 | 09:19:57.084 | 09:19:57.092 | 09:19:57.184 | ok     |     8 |    16 |       92 |
| A   |      2 | 09:20:57.092 | 09:20:57.097 | 09:20:57.130 | ok     |     5 |    21 |       33 |
| A   |      3 | 09:21:57.097 | 09:21:57.098 | 09:21:57.116 | ok     |     1 |    22 |       18 |
| A   |      4 | 09:22:57.098 | 09:22:57.099 | 09:22:57.125 | ok     |     1 |    23 |       26 |
| A   |      5 | 09:23:57.099 | 09:23:57.113 | 09:23:57.197 | ok     |    14 |    37 |       84 |
| A   |      6 | 09:24:57.113 | 09:24:57.117 | 09:24:57.152 | ok     |     4 |    41 |       35 |
| A   |      7 | 09:25:57.117 | 09:25:57.128 | 09:25:57.210 | ok     |    11 |    52 |       82 |
| A   |      8 | 09:26:57.128 | 09:26:57.140 | 09:26:57.202 | ok     |    12 |    64 |       62 |
| A   |      9 | 09:27:57.140 | 09:27:57.154 | 09:27:57.221 | ok     |    14 |    78 |       67 |
| A   |     10 | 09:28:57.154 | 09:28:57.163 | 09:28:57.200 | ok     |     9 |    87 |       37 |
| B   |      0 | 09:18:57.176 | 09:18:57.200 | 09:18:57.210 | ok     |    24 |    24 |       10 |
| B   |      1 | 09:19:57.200 | 09:19:59.204 | 09:19:59.212 | ok     |  2004 |  2028 |        8 |
| B   |      2 | 09:20:59.204 | 09:20:59.206 | 09:20:59.211 | ok     |     2 |  2030 |        5 |
| B   |      3 | 09:21:59.206 | 09:21:59.209 | 09:21:59.216 | ok     |     3 |  2033 |        7 |
| B   |      4 | 09:22:59.209 | 09:22:59.213 | 09:22:59.220 | ok     |     4 |  2037 |        7 |
| B   |      5 | 09:23:59.213 | 09:23:59.214 | 09:23:59.221 | ok     |     1 |  2038 |        7 |
| B   |      6 | 09:24:59.214 | 09:24:59.218 | 09:24:59.228 | ok     |     4 |  2042 |       10 |
| B   |      7 | 09:25:59.218 | 09:25:59.225 | 09:25:59.241 | ok     |     7 |  2049 |       16 |
| B   |      8 | 09:26:59.225 | 09:26:59.230 | 09:26:59.241 | ok     |     5 |  2054 |       11 |
| B   |      9 | 09:27:59.230 | 09:27:59.232 | 09:27:59.244 | ok     |     2 |  2056 |       12 |
| B   |     10 | 09:28:59.232 | 09:28:59.236 | 09:28:59.245 | ok     |     4 |  2060 |        9 |

## Reproduce

From a working checkout with dependencies installed, save the JavaScript block below as `cadence.mjs` in a temporary directory. Set `probe` to its absolute path. Run the following from the repository root. Use a fresh temporary home per process. Allow about 11 minutes. Keep only the sample lines beginning with `{"name":` and check for `paused S true`, `paused A true` and `paused B true` in the corresponding logs. Compare the logged next plan to the following recorded plan for each job and count starts per minute bucket relative to that job's first plan.

```bash
run_dir=$(mktemp -d)
for group in solo pair; do
  home_dir="$run_dir/$group"
  mkdir -p "$home_dir"
  HOME="$home_dir" OPENCLAW_HOME="$home_dir" OPENCLAW_STATE_DIR="$home_dir/.openclaw" GROUP="$group" \
    node --import ./scripts/tsx.mjs --input-type=module < "$probe" > "$run_dir/$group.log" 2>&1 &
done
wait
printf '%s\n' "$run_dir"
```

```js
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CronService } from "./src/cron/service.ts";
import { GatewayScheduler } from "./src/infra/gateway-scheduler.ts";

const group = process.env.GROUP;
if (!["solo", "pair"].includes(group)) throw Error("Choose solo or pair");
const names = group === "solo" ? ["S"] : ["A", "B"];
const root = mkdtempSync(join(tmpdir(), "period-"));
process.env.OPENCLAW_STATE_DIR = root;
const jobs = new Map();
const complete = Promise.withResolvers();
const service = new CronService({
  scheduler: new GatewayScheduler(),
  storePath: join(root, group, "cron", "jobs.json"),
  cronEnabled: true,
  log: { info() {}, debug() {}, warn: console.warn, error: console.error },
  enqueueSystemEvent() {
    throw Error("Unexpected system event");
  },
  runIsolatedAgentJob: async () => ({ status: "ok", summary: String(3 * 7) }),
  onEvent(e) {
    const job = jobs.get(e.jobId);
    if (!job || e.action !== "finished") return;
    const { runAtMs, durationMs, status, nextRunAtMs } = e;
    const n = job.count++;
    console.log(
      JSON.stringify({
        name: job.name,
        n,
        planned: job.next,
        runAtMs,
        durationMs,
        status,
        nextRunAtMs,
        finished: runAtMs + durationMs,
        delay: runAtMs - job.next,
        drift: runAtMs - job.anchor - n * 60000,
      }),
    );
    job.next = nextRunAtMs;
    if (jobs.size === names.length && [...jobs.values()].every((j) => j.count >= 11)) {
      complete.resolve();
    }
  },
});
const timer = setTimeout(() => complete.reject(Error("Sample incomplete")), 730000);
try {
  await service.start();
  const base = Date.now() + 5500;
  for (const name of names) {
    const job = await service.add({
      name,
      enabled: true,
      schedule: { kind: "every", everyMs: 60000, anchorMs: base + (name === "B" ? 100 : 0) },
      sessionTarget: "isolated",
      wakeMode: "next-heartbeat",
      payload: { kind: "agentTurn", message: "Local arithmetic" },
      delivery: { mode: "none" },
    });
    const next = job.state.nextRunAtMs;
    jobs.set(job.id, { name, next, anchor: next, count: 0 });
  }
  await complete.promise;
} finally {
  clearTimeout(timer);
  try {
    for (const [id, { name }] of jobs) {
      await service.update(id, { enabled: false });
      console.log("paused", name, (await service.readJob(id)).enabled === false);
    }
  } finally {
    service.stop();
  }
}
```
