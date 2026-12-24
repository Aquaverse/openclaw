import { createMemo, For, Show } from "solid-js";
import { getLocale, t } from "../../lib/reactive/i18n.ts";
import type { CronProps } from "./view-types.ts";

// Project only schedules that round-trip exactly. Complex expressions stay in the raw editor.
function clock(expr: string) {
  const match = /^(\d|[1-5]\d) (\d|1\d|2[0-3]) \* \* (\*|1-5|[0-6])$/u.exec(expr.trim());
  if (!match) {
    return;
  }
  return { time: match[2]!.padStart(2, "0") + ":" + match[1]!.padStart(2, "0"), day: match[3]! };
}
function choices() {
  const formatter = new Intl.DateTimeFormat(getLocale(), { weekday: "long" });
  return [
    { value: "*", label: t("cron.scheduleLabel.daily") },
    { value: "1-5", label: t("cron.scheduleLabel.weekdays") },
    ...[1, 2, 3, 4, 5, 6, 0].map((day) => ({
      value: String(day),
      label: formatter.format(new Date(2026, 10, 1 + day)),
    })),
  ];
}
export function describeClock(expr: string) {
  const value = clock(expr);
  return value
    ? choices().find((item) => item.value === value.day)?.label + " " + value.time
    : undefined;
}
export function ScheduleClock(props: CronProps) {
  const value = createMemo(() => clock(props.form.cronExpr));
  function update(time: string, day: string) {
    if (!time) {
      return;
    }
    const [hour, minute] = time.split(":");
    props.onFormChange({ cronExpr: Number(minute) + " " + Number(hour) + " * * " + day });
  }
  return (
    <Show when={value()}>
      {(current) => (
        <div class="schedule-clock">
          <select
            aria-label={t("cron.form.repeat")}
            value={current().day}
            onChange={(e) => update(current().time, e.currentTarget.value)}
          >
            <For each={choices()}>
              {(item) => (
                <option value={item.value} selected={current().day === item.value}>
                  {item.label}
                </option>
              )}
            </For>
          </select>
          <input
            type="time"
            aria-label={t("cron.form.schedule")}
            value={current().time}
            onChange={(e) => update(e.currentTarget.value, current().day)}
          />
        </div>
      )}
    </Show>
  );
}
