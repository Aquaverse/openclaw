import { createSubsystemLogger } from "../../logging/subsystem.js";
import type { CronSchedule } from "../types.js";

const log = createSubsystemLogger("cron");

type LifecycleRecord = {
  jobId: string;
  scheduleKind?: CronSchedule["kind"];
  deleteAfterRun?: boolean;
  runId?: string;
  runAtMs?: number;
  status?: string;
};

export function logCronLifecycle(
  entry: LifecycleRecord &
    (
      | { action: "started" | "finished" }
      | {
          action: "removed";
          reason: "one-shot-completed" | "one-shot-recovered" | "remove-request" | "agent-removed";
        }
    ),
) {
  // The desktop support log captures console text, even when metadata is omitted.
  log.info("job lifecycle", { ...entry, consoleMessage: `job lifecycle ${JSON.stringify(entry)}` });
}
