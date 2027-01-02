import { formatDateTimeLocal } from "../../lib/cron/form-schedule.ts";
import type { CronFormState } from "../../lib/cron/types.ts";

// Parse the entire time first. Requiring a nonempty capture in the time
// pattern lets it give back a minute suffix or "提醒我" as the action.
function scheduleAction(tail: string) {
  const action = tail.replace(/^[\s,，:：]*(?:提醒我[\s,，:：]*)?/u, "");
  return /^[\s\p{P}]*$/u.test(action) ? "" : action;
}

// Only prefill an unambiguous local time. Saving remains the editor's responsibility.
export function scheduleDraft(input: string, now = new Date()): Partial<CronFormState> | undefined {
  const value = input.trim();
  const relative = /^(\d+)\s*(小时|分钟)后(.*)$/u.exec(value);
  if (relative) {
    const minutes = Number(relative[1]) * (relative[2] === "小时" ? 60 : 1);
    if (
      !Number.isSafeInteger(minutes) ||
      minutes < 1 ||
      !Number.isFinite(new Date(now.getTime() + minutes * 60000).getTime())
    ) {
      return;
    }
    const name = scheduleAction(relative[3]!);
    if (!name) {
      return;
    }
    return {
      name,
      payloadText: name,
      scheduleKind: "at",
      scheduleAt: formatDateTimeLocal(new Date(now.getTime() + minutes * 60000).toISOString()),
    };
  }
  const match =
    /^(每天|每个?工作日|每周[一二三四五六日天]|下周[一二三四五六日天]|今天|明天|daily|weekdays|fridays|werktags|freitags|täglich|morgen|tomorrow)\s*(?:at\s+)?(早上|上午|中午|下午|晚上)?(\d{1,2})(?:[:：](\d{2})|点(半|\d{1,2}分?)?|时)(.*)$/iu.exec(
      value,
    );
  if (!match) {
    return;
  }
  const period = match[1]!.toLowerCase(),
    part = match[2],
    name = scheduleAction(match[6]!);
  let hour = Number(match[3]);
  const minute = match[5] === "半" ? 30 : Number(match[4] ?? match[5]?.replace("分", "") ?? 0);
  if (!name || minute > 59 || hour > 23 || (part && (hour < 1 || hour > 12)) || /^\d/u.test(name)) {
    return;
  }
  if (part === "下午" || part === "晚上" || part === "中午") {
    hour = (hour % 12) + 12;
  }
  const weekday = "日一二三四五六".indexOf(period.slice(-1).replace("天", "日"));
  const common = { name, payloadText: name };
  if (period.startsWith("下周") || ["今天", "明天", "tomorrow", "morgen"].includes(period)) {
    const when = new Date(now);
    const days = period.startsWith("下周")
      ? 7 - (now.getDay() || 7) + (weekday || 7)
      : period === "今天"
        ? 0
        : 1;
    when.setDate(when.getDate() + days);
    when.setHours(hour, minute, 0, 0);
    if (when <= now || when.getHours() !== hour) {
      return;
    }
    return { ...common, scheduleKind: "at", scheduleAt: formatDateTimeLocal(when.toISOString()) };
  }
  const day =
    period.includes("工作日") || period === "weekdays" || period === "werktags"
      ? "1-5"
      : period === "fridays" || period === "freitags"
        ? 5
        : period.startsWith("每周")
          ? weekday
          : "*";
  return {
    ...common,
    scheduleKind: "cron",
    cronExpr: minute + " " + hour + " * * " + day,
    cronTz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    scheduleExact: true,
  };
}
