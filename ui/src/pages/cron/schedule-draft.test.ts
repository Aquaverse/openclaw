import { expect, it } from "vitest";
import { scheduleDraft } from "./schedule-draft.ts";
it("prepares a local schedule for review without guessing ambiguous times", () => {
  const now = new Date(2026, 10, 16, 9);
  expect(scheduleDraft("下周五下午3:30提醒我提交报价", now)).toMatchObject({
    scheduleAt: "2026-11-27T15:30",
    name: "提交报价",
  });
  expect(scheduleDraft("每个工作日 8:30 给我今日简报", now)).toMatchObject({
    cronExpr: "30 8 * * 1-5",
  });
  expect(scheduleDraft("明天25:30提醒我提交报价", now)).toBeUndefined();
  expect(scheduleDraft("稍后提醒我", now)).toBeUndefined();
});

it("uses local calendar dates over month and year boundaries", () => {
  const now = new Date(2026, 11, 31, 23);
  expect(scheduleDraft("2小时后提醒我提交报价", now)?.scheduleAt).toBe("2027-01-01T01:00");
  expect(scheduleDraft("明天早上8点整理简报", now)?.scheduleAt).toBe("2027-01-01T08:00");
  expect(scheduleDraft("今天早上8点整理简报", now)).toBeUndefined();
  expect(scheduleDraft("Daily 12:00 Prepare report", now)?.cronExpr).toBe("0 12 * * *");
  expect(scheduleDraft("Werktags 08:30 Bericht erstellen", now)?.cronExpr).toBe("30 8 * * 1-5");
});
