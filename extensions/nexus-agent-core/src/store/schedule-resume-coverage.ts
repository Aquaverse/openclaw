import type { ScheduleRecord } from "../schedule/types.js";

type Query = (sql: string, ...params: (string | number)[]) => Record<string, unknown> | undefined;

/** Preserve the last known check result while restoring a paused schedule's timetable. */
export function resumedCoverage(
  one: Query,
  owner: string,
  schedule: ScheduleRecord,
): { coverageState: "on_plan" | "degraded"; coverageNote: string | null } {
  const latest = one(
    "SELECT turn_state, fail_reason, report_json FROM schedule_triggers WHERE owner_id = ? AND schedule_id = ? AND outcome = 'created' ORDER BY planned_at DESC, created_at DESC LIMIT 1",
    owner,
    schedule.id,
  );
  if (latest?.turn_state === "failed" || latest?.fail_reason) {
    return { coverageState: "degraded", coverageNote: "check_failed" };
  }
  if (typeof latest?.report_json === "string") {
    try {
      const report = JSON.parse(latest.report_json) as { outcome?: unknown };
      if (report.outcome === "cannot_check") {
        return { coverageState: "degraded", coverageNote: "check_failed" };
      }
    } catch {
      // Malformed historical evidence is non-authoritative.
    }
  }
  return { coverageState: "on_plan", coverageNote: null };
}

export function markMissedWindow(
  patch: (
    owner: string,
    id: string,
    columns: Record<string, string | number | null>,
    now: number,
  ) => void,
  owner: string,
  scheduleId: string,
  now: number,
): void {
  patch(
    owner,
    scheduleId,
    {
      status: "ended",
      stop_reason: "missed_window",
      ended_at: now,
      pause_source: null,
      next_due_at: null,
    },
    now,
  );
}
