import { expect, it } from "vitest";
import type { CronJob } from "../cron/types.js";
import { alertPlans, planSession, projectLabel } from "./alert-schedules.js";

function job(schedule: CronJob["schedule"], extra: Partial<CronJob> = {}): CronJob {
  return {
    id: schedule.kind,
    schedule,
    name: "private prompt",
    enabled: true,
    createdAtMs: 1,
    updatedAtMs: 2,
    sessionTarget: "isolated",
    wakeMode: "now",
    payload: { kind: "agentTurn", message: "private payload" },
    state: { nextRunAtMs: 100 },
    ...extra,
  };
}
it("exports just the six eligible schedule shapes, explicit titles and active windows", () => {
  const hours = { start: "09:00", end: "18:00" };
  const jobs = [
    job({ kind: "stream", command: ["private"] }),
    job({ kind: "event", source: "fixture", options: { private: "x" } }, { activeHours: hours }),
    job(
      { kind: "on-exit", command: "private", cwd: "/private" },
      { activeHours: { ...hours, timezone: "local" } },
    ),
    job({ kind: "at", at: "2026-01-01T00:00:00Z" }, { displayName: "  每日\n巡检 " }),
    job({ kind: "every", everyMs: 5000 }, { displayName: "~/private" }),
    job({ kind: "cron", expr: "0 6 * * *", staggerMs: 1000 }),
    job({ kind: "every", everyMs: 10 }, { state: {} }),
    job({ kind: "every", everyMs: 10 }, { enabled: false }),
    job(
      { kind: "every", everyMs: 10 },
      { declarationKey: "memory-core:memory-dreaming-promotion" },
    ),
  ];
  const plans = alertPlans(jobs, "Asia/Shanghai", "Europe/Berlin", new Map([["at", "公开项目"]]));
  expect(plans).toEqual([
    { id: "at", name: "每日 巡检", kind: "at", next_ms: 100, project_name: "公开项目" },
    {
      id: "cron",
      name: "",
      kind: "cron",
      next_ms: 100,
      expr: "0 6 * * *",
      tz: "Asia/Shanghai",
      stagger_ms: 1000,
    },
    { id: "event", name: "", kind: "event", active_hours: { ...hours, timezone: "Europe/Berlin" } },
    { id: "every", name: "", kind: "every", next_ms: 100, every_ms: 5000 },
    {
      id: "on-exit",
      name: "",
      kind: "on-exit",
      active_hours: { ...hours, timezone: "Asia/Shanghai" },
    },
    { id: "stream", name: "", kind: "stream" },
  ]);
});

it("does not extrapolate dynamic cadence or leak creator/session paths", () => {
  const item = job(
    { kind: "cron", expr: "0 6 * * *" },
    {
      pacing: { min: "5m" },
      owner: { sessionKey: "creator", agentId: "main" },
      sessionTarget: "session:delivery",
      sessionKey: "private",
    },
  );
  expect(alertPlans([item], "UTC")).toEqual([{ id: "cron", kind: "cron", next_ms: 100, name: "" }]);
  expect(planSession(item)).toEqual({ key: "creator", agentId: "main" });
  expect(planSession({ ...item, owner: undefined }, "main")).toEqual({
    key: "delivery",
    agentId: "main",
  });
  expect(projectLabel("private", "/repo/private")).toBe("");
  expect(projectLabel("/repo/private", "/checkout")).toBe("");
  expect(projectLabel("A/B", "/checkout")).toBe("");
  expect(projectLabel(" 报表\n项目 ", "/checkout")).toBe("报表 项目");
});
