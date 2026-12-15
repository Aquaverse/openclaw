import type { CronJob } from "./types.js";

/** Only bundled maintenance declarations and their legacy markers belong here. */
export function isManagedMaintenanceJob(job: CronJob): boolean {
  if (job.declarationKey === "memory-core:memory-dreaming-promotion") return true;
  const token =
    job.payload.kind === "agentTurn"
      ? job.payload.message
      : job.payload.kind === "systemEvent"
        ? job.payload.text
        : undefined;
  return Boolean(
    token &&
    [
      "__openclaw_memory_core_short_term_promotion_dream__",
      "__openclaw_memory_core_light_sleep__",
      "__openclaw_memory_core_rem_sleep__",
    ].includes(token),
  );
}
