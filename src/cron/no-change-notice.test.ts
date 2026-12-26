import { expect, it } from "vitest";
import { cronNoChangeNotice } from "./no-change-notice.js";
import { createScheduledCheck } from "./scheduled-query.js";

it.each([
  "检查邮箱，完全无变化则 NO_REPLY。",
  "检查表格，没变化就不通知。",
  "没有变化不用发消息",
  "仅在有变化时通知我",
  "Check reports. Only notify me if it changes.",
  "Check the queue. Stay silent when unchanged.",
  "Notify me only when something changes.",
  "有变化才通知我",
  "Prüfe E-Mails. Nur bei Änderungen benachrichtigen.",
])("respects saved silence instructions: %s", (goal) => {
  expect(
    cronNoChangeNotice(createScheduledCheck(goal, false), "watch", {
      outcome: "no_change",
      summary: "No updates",
    }),
  ).toBeUndefined();
});

it("reports the verified summary or localized fallback without interpreting unrelated results", () => {
  const check = createScheduledCheck("检查项目进展", false);
  const result = { outcome: "no_change" } as const;
  expect(cronNoChangeNotice(check, "watch", result)).toBe("检查完成，未发现变化。");
  expect(
    cronNoChangeNotice(check, "watch", { ...result, summary: "本次检查了 9 项，均无变化。" }),
  ).toBe("本次检查了 9 项，均无变化。");
  expect(cronNoChangeNotice(check, "heartbeat-main", result)).toBeUndefined();
  expect(cronNoChangeNotice(undefined, "watch", result)).toBeUndefined();
  expect(
    cronNoChangeNotice(check, "watch", { outcome: "blocked", summary: "Offline" }),
  ).toBeUndefined();
});

it("does not mistake a recipient restriction for silence", () => {
  const check = createScheduledCheck("Check reports and only send to me.", false);
  expect(cronNoChangeNotice(check, "watch", { outcome: "no_change" })).toBe(
    "Check complete. No changes.",
  );
});
