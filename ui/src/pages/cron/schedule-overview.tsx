import { createMemo, createSignal, For, Show } from "solid-js";
import type { CronJob } from "../../api/types.ts";
import { gatewayPresentationScope } from "../../app/gateway-presentation-scope.ts";
import { Icon } from "../../components/solid/icon.tsx";
import {
  isCronJobActiveFailure,
  isCronJobRunning,
  resolveCronJobLastRunStatus,
} from "../../lib/cron-status.ts";
import { createMsFormatter, formatRelativeTimestamp } from "../../lib/format.ts";
import { formatCronCadence } from "../../lib/presenter.ts";
import { useApplication } from "../../lib/reactive/context.ts";
import { getLocale, t } from "../../lib/reactive/i18n.ts";
import { describeClock } from "./schedule-clock.tsx";
import { scheduleDraft } from "./schedule-draft.ts";
import { createScheduleProjects } from "./schedule-project.ts";
import { EnabledSwitch, JobMenu } from "./view-controls.tsx";
import { checkOutcomeLabel, describeJobNextRun } from "./view-job-status.tsx";
import type { CronProps } from "./view-types.ts";
import "../../styles/cron-schedules.css";

const copy = (zh: string, en: string, de: string) =>
  getLocale().startsWith("zh") ? zh : getLocale() === "de" ? de : en;
const stamp = createMsFormatter({
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const filters = ["all", "active", "paused", "done", "skipped", "attention"] as const;
type Filter = (typeof filters)[number];
function category(job: CronJob): Filter {
  if (isCronJobRunning(job) || (job.enabled && job.state?.admissionDeferred)) {
    return "active";
  }
  const status = resolveCronJobLastRunStatus(job);
  if (
    isCronJobActiveFailure(job) ||
    ((job.enabled || job.schedule.kind === "at") &&
      (status === "blocked" || status === "needs_attention"))
  ) {
    return "attention";
  }
  if (job.schedule.kind === "at" && job.state?.nextRunAtMs == null) {
    if (status === "ok") {
      return "done";
    }
    if (status === "skipped") {
      return "skipped";
    }
    if (status === "error") {
      return "attention";
    }
  }
  return job.enabled ? "active" : "paused";
}
const labels = () => ({
  all: t("cron.tabs.all"),
  active: t("cron.tabs.active"),
  paused: t("cron.tabs.paused"),
  done: t("cron.runs.runStatusOk"),
  skipped: t("cron.runs.runStatusSkipped"),
  attention: copy("待处理", "Needs attention", "Handlungsbedarf"),
});
function Compose(props: CronProps) {
  const [input, setInput] = createSignal("");
  const [invalid, setInvalid] = createSignal(false);
  const presets = () =>
    [
      [
        copy("每日工作简报", "Daily briefing", "Tagesübersicht"),
        copy(
          "每个工作日 8:30 给我今日简报",
          "Weekdays 08:30 Prepare my daily briefing",
          "Werktags 08:30 Tagesübersicht erstellen",
        ),
      ],
      [
        copy("周五经营周报草稿", "Weekly report", "Wochenbericht"),
        copy(
          "每周五 16:00 整理本周经营周报草稿",
          "Fridays 16:00 Draft a weekly report",
          "Freitags 16:00 Wochenbericht entwerfen",
        ),
      ],
      [
        copy("傍晚逾期检查", "Overdue tasks", "Überfällige Aufgaben"),
        copy(
          "每天 18:00 检查逾期任务",
          "Daily 18:00 Review overdue tasks",
          "Täglich 18:00 Überfällige Aufgaben prüfen",
        ),
      ],
      [
        copy("午间邮件摘要", "Inbox digest", "E-Mail-Übersicht"),
        copy(
          "每天 12:00 汇总上午收到的邮件",
          "Daily 12:00 Summarize morning emails",
          "Täglich 12:00 E-Mails zusammenfassen",
        ),
      ],
    ] as const;
  function update(value: string) {
    setInput(value);
    setInvalid(false);
  }
  return (
    <>
      <form
        class="schedule-compose"
        onSubmit={(e) => {
          e.preventDefault();
          const draft = scheduleDraft(input());
          if (!draft) {
            setInvalid(true);
            return;
          }
          props.onOpenCreate(draft);
        }}
      >
        <div>
          <span class="schedule-avatar">
            <Icon name="sparkles" />
          </span>
          <input
            aria-label={t("cron.list.newTask")}
            placeholder={presets()[0][1]}
            value={input()}
            onInput={(e) => update(e.currentTarget.value)}
          />
          <button
            class="btn primary"
            type="submit"
            disabled={!input().trim() || props.busy || !props.connected}
          >
            <Icon name="clock" />
            {copy("安排任务", "Schedule", "Planen")}
          </button>
        </div>
        <small role="status">
          {invalid()
            ? copy(
                "请填写明确的时间和任务，例如「每天 08:30 整理简报」，或点“新建定时任务”手动设置。",
                "Include a time and task, e.g. Daily 08:30 Prepare a briefing, or use New schedule.",
                "Zeit und Aufgabe angeben, z. B. Täglich 08:30 Bericht erstellen, oder manuell planen.",
              )
            : copy(
                "先核对执行时间和任务内容，确认后才会创建。",
                "Review the time and instructions before creating a schedule.",
                "Zeit und Aufgabe vor dem Erstellen prüfen.",
              )}
        </small>
      </form>
      <div class="schedule-presets">
        <span>{copy("试试这些", "Try these", "Vorlagen")}</span>
        <For each={presets()}>
          {(item) => (
            <button
              type="button"
              disabled={props.busy || !props.connected}
              onClick={() => {
                const draft = scheduleDraft(item[1]);
                if (draft) {
                  props.onOpenCreate({ ...draft, name: item[0] });
                } else {
                  update(item[1]);
                }
              }}
            >
              {item[0]}
            </button>
          )}
        </For>
      </div>
    </>
  );
}

export function ScheduleOverview(props: CronProps) {
  const app = useApplication();
  const createProjectName = createScheduleProjects(app, () => props.connected);
  const [tab, setTab] = createSignal<Filter>("all");
  const matches = (row: { job: CronJob; status: Filter }, filter: Filter) =>
    filter === "all" || (filter === "active" ? row.job.enabled : row.status === filter);
  const groups = createMemo(() => props.jobs.map((job) => ({ job, status: category(job) })));
  const shown = createMemo(() => groups().filter((row) => matches(row, tab())));
  const upcoming = createMemo(() => {
    const now = Date.now();
    return props.jobs
      .flatMap((job) => {
        const at = job.state?.nextRunAtMs;
        return job.enabled && at && at >= now && at <= now + 7 * 86400000 ? [{ job, at }] : [];
      })
      .toSorted((a, b) => a.at - b.at)
      .slice(0, 6);
  });
  const create = () => props.canCreate ?? props.canManage;
  const open = (job: CronJob) =>
    app.navigate("cron", { search: "?job=" + encodeURIComponent(job.id) });
  return (
    <section class="schedule-board">
      <header>
        <div>
          <h1>{copy("定时任务", "Scheduled tasks", "Geplante Aufgaben")}</h1>
          <p>
            {copy(
              "安排定期汇总、提醒和检查，在这里查看运行结果。",
              "Schedule summaries, reminders and checks, then review their results here.",
              "Zusammenfassungen, Erinnerungen und Prüfungen planen und Ergebnisse ansehen.",
            )}
          </p>
        </div>
        <Show when={create()}>
          <button
            class="btn"
            data-test-id="cron-new-task"
            disabled={props.busy || !props.connected}
            onClick={() => props.onOpenCreate()}
          >
            <Icon name="plus" />
            {copy("新建定时任务", "New schedule", "Neue Aufgabe")}
          </button>
        </Show>
      </header>
      <div class="schedule-layout">
        <div class="schedule-main">
          <Show when={create() && props.gateway && gatewayPresentationScope(props.gateway)} keyed>
            {(_scope) => <Compose {...props} />}
          </Show>
          <Show when={props.jobsHasMore}>
            <small>
              {copy(
                "以下统计和筛选仅包含已加载的任务。",
                "Counts and filters cover loaded tasks only.",
                "Zahlen und Filter gelten für geladene Aufgaben.",
              )}
            </small>
          </Show>
          <div class="schedule-tabs" role="group" aria-label={t("cron.tabs.filterLabel")}>
            <For each={filters}>
              {(key) => (
                <button aria-pressed={tab() === key ? "true" : "false"} onClick={() => setTab(key)}>
                  {labels()[key]}{" "}
                  <span>
                    {key === "all"
                      ? groups().length
                      : groups().filter((row) => matches(row, key)).length}
                  </span>
                </button>
              )}
            </For>
          </div>
          <Show when={props.listError}>
            <div role="alert">
              {props.listError}{" "}
              <button class="btn" onClick={() => void props.onRefresh()}>
                {t("common.retry")}
              </button>
            </div>
          </Show>
          <For each={shown()} keyed={(entry) => entry.job.id}>
            {(entry) => {
              const job = () => entry().job;
              const projectName = createProjectName(job);
              const can = () => props.canManageJob?.(job()) ?? props.canManage;
              const last = () => resolveCronJobLastRunStatus(job());
              const cadence = () => {
                const schedule = job().schedule;
                return schedule.kind === "cron"
                  ? (describeClock(schedule.expr) ?? formatCronCadence(job())) +
                      (schedule.tz ? " · " + schedule.tz : "")
                  : formatCronCadence(job());
              };
              return (
                <article class="schedule-card" data-status={entry().status}>
                  <button
                    class="schedule-open"
                    data-test-id={"schedule-open-" + job().id}
                    onClick={() => open(job())}
                  >
                    <span class="schedule-icon">
                      <Icon
                        name={
                          job().schedule.kind === "at"
                            ? "bell"
                            : /邮件|mail|inbox/iu.test(job().name)
                              ? "mail"
                              : /报告|周报|report/iu.test(job().name)
                                ? "fileText"
                                : "automations"
                        }
                      />
                    </span>
                    <span>
                      <strong>{job().displayName || job().name}</strong>
                      <Show
                        when={projectName()}
                        fallback={
                          <small class="schedule-project-fallback">
                            {projectName() !== null &&
                              copy("独立任务", "Standalone task", "Eigenständige Aufgabe")}
                          </small>
                        }
                      >
                        {(name) => (
                          <small class="schedule-project" title={name()}>
                            <Icon name="folder" />
                            <span class="sr-only">{t("sessionHovercard.projectLabel")} </span>
                            <bdi>{name()}</bdi>
                          </small>
                        )}
                      </Show>
                      <small>
                        {cadence()} ·{" "}
                        {job().enabled &&
                        job().state?.nextRunAtMs &&
                        !isCronJobRunning(job()) &&
                        !job().state.admissionDeferred
                          ? t("cron.form.nextRunAt", { at: stamp(job().state.nextRunAtMs) })
                          : describeJobNextRun(job())}
                      </small>
                      <Show when={!isCronJobRunning(job()) && !job().state?.admissionDeferred}>
                        <small class="schedule-last" data-result={last()}>
                          {job().state?.lastRunAtMs ? stamp(job().state.lastRunAtMs) + " · " : ""}
                          {checkOutcomeLabel(last()) ??
                            (last() === "unknown"
                              ? copy("尚无运行记录", "No runs yet", "Noch keine Ausführung")
                              : last() === "ok"
                                ? t("cron.runs.runStatusOk")
                                : last() === "skipped"
                                  ? t("cron.runs.runStatusSkipped")
                                  : t("cron.runs.runStatusError"))}
                        </small>
                      </Show>
                    </span>
                  </button>
                  <Show when={can()}>
                    <div class="schedule-actions">
                      <button
                        class="schedule-play"
                        title={t("cron.actions.runNow")}
                        aria-label={t("cron.actions.runNow") + " " + job().name}
                        disabled={props.busy || !props.connected || isCronJobRunning(job())}
                        onClick={() => props.onRun(job())}
                      >
                        <Icon name="play" />
                      </button>
                      <JobMenu
                        {...props}
                        job={job()}
                        canManage={can()}
                        onEdit={() => props.onSelectJob(job(), null, true)}
                      />
                      <EnabledSwitch {...props} job={job()} compact />
                    </div>
                  </Show>
                </article>
              );
            }}
          </For>
          <Show when={!shown().length && !props.listError}>
            <p class="schedule-blank">
              {props.jobsLoading
                ? t("cron.list.loading")
                : props.jobs.length
                  ? copy("没有符合条件的任务", "No matching tasks", "Keine passenden Aufgaben")
                  : t("cron.list.emptyTitle")}
            </p>
          </Show>
          <Show when={props.jobsHasMore}>
            <button
              class="btn"
              disabled={props.jobsLoading}
              onClick={() => void props.onLoadMoreJobs()}
            >
              {t("cron.list.loadMore")}
            </button>
          </Show>
        </div>
        <aside>
          <section>
            <h2>
              {copy("接下来", "Up next", "Demnächst")}{" "}
              <small>{copy("未来 7 天", "Next 7 days", "Nächste 7 Tage")}</small>
            </h2>
            <For
              each={upcoming()}
              fallback={
                <small>
                  {props.jobsLoading
                    ? t("common.loading")
                    : copy(
                        "暂无即将运行的任务",
                        "No upcoming runs",
                        "Keine geplanten Ausführungen",
                      )}
                </small>
              }
            >
              {(item) => (
                <button onClick={() => open(item.job)}>
                  <strong>
                    {stamp(item.at)} · {item.job.displayName || item.job.name}
                  </strong>
                  <small>{formatRelativeTimestamp(item.at)}</small>
                </button>
              )}
            </For>
          </section>
          <section>
            <h2>{copy("任务概览", "Overview", "Übersicht")}</h2>
            <p>
              {t("cron.tabs.active")} {props.jobs.filter((job) => job.enabled).length} /{" "}
              {props.jobs.length}
            </p>
            <button
              data-test-id="schedule-activity"
              onClick={() => app.navigate("cron", { search: "?activity" })}
            >
              <Icon name="clock" />
              {t("cron.list.runHistory")}
            </button>
          </section>
        </aside>
      </div>
    </section>
  );
}
