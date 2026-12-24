import { createMemo, For, Show } from "solid-js";
import { computeNextRunAtMs } from "../../../../src/cron/schedule.js";
import type { CronJob } from "../../api/types.ts";
import { isCronJobRunning } from "../../lib/cron-status.ts";
import { buildCronSchedule, hasUnchangedCronSchedule } from "../../lib/cron/form-schedule.ts";
import type { CronFormState } from "../../lib/cron/types.ts";
import { getLocale } from "../../lib/reactive/i18n.ts";

type PreviewProps = { form?: CronFormState; job?: CronJob };

export function previewRuns({ form, job }: PreviewProps, now: number) {
  const kind = form?.scheduleKind ?? job?.schedule.kind;
  if (!(form?.enabled ?? job?.enabled) || (kind !== "at" && kind !== "every" && kind !== "cron")) {
    return;
  }
  try {
    const saved = job && (!form || hasUnchangedCronSchedule(form, job));
    const schedule = form && !saved ? buildCronSchedule(form, job?.schedule) : job?.schedule;
    if (
      !schedule ||
      (schedule.kind !== "at" && schedule.kind !== "every" && schedule.kind !== "cron")
    ) {
      return;
    }
    // Keep the scheduler's actual first deadline, including any retry or stagger.
    const first =
      saved && job
        ? isCronJobRunning(job)
          ? undefined
          : job.state?.nextRunAtMs
        : computeNextRunAtMs(schedule, now);
    if (first === undefined || !Number.isFinite(first) || first <= now) {
      return;
    }
    const following: number[] = [];
    let cursor = first;
    while (following.length < 3) {
      const next = computeNextRunAtMs(schedule, cursor);
      if (next === undefined || next <= cursor) {
        break;
      }
      following.push(next);
      cursor = next;
    }
    return { first, following, timeZone: schedule.kind === "cron" ? schedule.tz : undefined };
  } catch {
    // Incomplete expressions and time zones are validated by the editor.
    return undefined;
  }
}

export const nextRunLabel = () =>
  getLocale().startsWith("zh") ? "下次运行" : getLocale() === "de" ? "Nächster Lauf" : "Next run";

export function SchedulePreview(props: PreviewProps) {
  const runs = createMemo(() => previewRuns(props, Date.now()));
  const formatter = createMemo(() => {
    const preview = runs();
    const seconds = preview?.following.some((ms) => ms - preview.first < 60000);
    return new Intl.DateTimeFormat(getLocale(), {
      timeZone: preview?.timeZone || undefined,
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      ...(seconds ? { second: "2-digit" } : {}),
    });
  });
  const stamp = (ms: number) => (
    <time datetime={new Date(ms).toISOString()}>{formatter().format(ms)}</time>
  );
  return (
    <>
      <Show when={runs()} keyed>
        {(preview) => (
          <span class="schedule-preview">
            {props.form ? (
              <strong>
                {nextRunLabel()} · {stamp(preview.first)}
              </strong>
            ) : null}
            {preview.following.length ? (
              <span class="schedule-following">
                <span>
                  {getLocale().startsWith("zh")
                    ? "之后预计"
                    : getLocale() === "de"
                      ? "Danach voraussichtlich"
                      : "Then, approximately"}
                </span>
                <For each={preview.following}>{(ms) => stamp(ms)}</For>
              </span>
            ) : null}
          </span>
        )}
      </Show>
    </>
  );
}
