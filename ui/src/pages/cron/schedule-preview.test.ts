import { expect, it } from "vitest";
import { DEFAULT_CRON_FORM } from "../../lib/cron/state.ts";
import { createCronJob } from "../../test-helpers/cron.ts";
import { previewRuns } from "./schedule-preview.tsx";

const now = Date.parse("2026-03-06T12:00:00Z");

it("skips weekends and keeps local time through the daylight saving transition", () => {
  const form = {
    ...DEFAULT_CRON_FORM,
    scheduleKind: "cron" as const,
    cronExpr: "30 8 * * 1-5",
    cronTz: "America/New_York",
  };
  expect(previewRuns({ form }, now)).toMatchObject({
    first: Date.parse("2026-03-06T13:30:00Z"),
    following: [9, 10, 11].map((day) =>
      Date.parse(`2026-03-${String(day).padStart(2, "0")}T12:30:00Z`),
    ),
  });
  expect(previewRuns({ form: { ...form, cronExpr: "?" } }, now)).toBeUndefined();
});

it("uses the saved deadline for intervals and never invents repeat runs for a one-shot", () => {
  const job = createCronJob("1", "Demo", {
    schedule: { kind: "every", everyMs: 30000 },
    state: { nextRunAtMs: now + 1000 },
  });
  expect(previewRuns({ job }, now)?.following).toEqual([31000, 61000, 91000].map((ms) => now + ms));
  expect(previewRuns({ job: { ...job, enabled: false } }, now)).toBeUndefined();
  expect(
    previewRuns(
      { job: { ...job, schedule: { kind: "at", at: new Date(now + 1000).toISOString() } } },
      now,
    )?.following,
  ).toEqual([]);
});
