import type { CronJob, CronRunLogEntry } from "../../api/types.ts";
import { Icon } from "../../components/solid/icon.tsx";
import { isCronJobRunning } from "../../lib/cron-status.ts";
import { formatUiExternalText } from "../../lib/format-error.ts";
import { formatMs, formatRelativeTimestamp } from "../../lib/format.ts";
import { formatCronSchedule } from "../../lib/presenter.ts";
import { getLocale, t } from "../../lib/reactive/i18n.ts";
export function checkOutcomeLabel(status: string): string | undefined {
  const lang = getLocale();
  if (status === "no_change") {
    return lang.startsWith("zh") ? "无变化" : lang === "de" ? "Keine Änderungen" : "No changes";
  }
  if (status === "blocked") {
    return lang.startsWith("zh")
      ? "检查受阻"
      : lang === "de"
        ? "Prüfung blockiert"
        : "Check blocked";
  }
  if (status === "needs_attention") {
    return `${t("cron.runs.runStatusOk")} · ${t("chat.sessionDetails.automationAttention")}`;
  }
  return undefined;
}

export function describeJobSchedule(job: CronJob): string {
  if (job.schedule.kind !== "event") {
    return formatCronSchedule(job);
  }
  const { source, options } = job.schedule;
  return source === "mcp-events"
    ? t("cron.events.summary", {
        server: typeof options.server === "string" ? options.server : "",
        name: typeof options.name === "string" ? options.name : "",
      })
    : `${t("cron.events.label")}: ${source}`;
}

// Keep the execution filter separate from the final outcome displayed on the row.
export function runDisplayStatus(entry: CronRunLogEntry) {
  if (entry.status === "ok") {
    if (entry.completionStatus === "failed") {
      return "error";
    }
    if (entry.result?.outcome === "blocked" || entry.result?.outcome === "needs_attention") {
      return entry.result.outcome;
    }
    if (entry.completionStatus === "unknown") {
      return "unknown";
    }
  }
  return entry.status ?? "unknown";
}
// Only the matching occurrence can supersede an out-of-date cron.get response.
export function finishedOccurrence(job: CronJob, history?: CronRunLogEntry[]) {
  return isCronJobRunning(job)
    ? history?.find(
        (entry) =>
          entry.jobId === job.id && entry.runAtMs === job.state.runningAtMs && entry.status,
      )
    : undefined;
}

/** Runtime facts, not the authored occurrence, decide what happens next. */
export function describeJobNextRun(
  job: CronJob,
  absolute = false,
  history?: CronRunLogEntry[],
): string {
  const labels = {
    ok: "cron.runs.runStatusOk",
    error: "cron.runs.runStatusError",
    skipped: "cron.runs.runStatusSkipped",
  };
  const running = isCronJobRunning(job);
  const ended =
    job.schedule.kind === "at" && job.state?.nextRunAtMs == null && job.state?.lastRunStatus;
  if (running || ended) {
    const terminal = running
      ? finishedOccurrence(job, history)
      : history?.find(
          (entry) =>
            entry.jobId === job.id &&
            entry.runAtMs != null &&
            entry.runAtMs === job.state.lastRunAtMs &&
            entry.status,
        );
    if (terminal) {
      const status = runDisplayStatus(terminal);
      if (status === "blocked" || status === "needs_attention") {
        return checkOutcomeLabel(status) ?? t("cron.runs.runStatusUnknown");
      }
      if (
        status === "error" &&
        terminal.status === "ok" &&
        terminal.deliveryStatus === "not-delivered"
      ) {
        return t("cron.runs.deliveryNotDelivered");
      }
      return status === "unknown" ? t("cron.runs.runStatusUnknown") : t(labels[status]);
    }
    if (running || !ended) {
      return t("cron.runs.runStatusRunning");
    }
    if (
      ended === "ok" &&
      job.state.lastDeliveryStatus === "not-delivered" &&
      !job.state.deliverySuppressionReason
    ) {
      return t("cron.runs.deliveryNotDelivered");
    }
    return t(labels[ended]);
  }
  if (job.state?.autoDisabled) {
    return t("cron.attention.noNextRun");
  }
  if (!job.enabled) {
    return t("cron.list.paused");
  }
  const waiting = job.state?.admissionDeferred;
  if (waiting) {
    return t("cron.jobState.waiting", {
      reason: formatUiExternalText(waiting.reason),
      since: formatMs(waiting.sinceMs),
    });
  }
  const next = job.state?.nextRunAtMs;
  return next === undefined
    ? t("cron.form.noNextRun")
    : absolute
      ? t("cron.form.nextRunAt", { at: formatMs(next) })
      : t("cron.jobState.nextRelative", { at: formatRelativeTimestamp(next) });
}

export function TriggerIndicator() {
  return (
    <span
      class="cron-trigger-icon"
      role="img"
      aria-label={t("cron.form.triggerConfigured")}
      title={t("cron.form.triggerConfigured")}
    >
      <Icon name="gitBranch" />
    </span>
  );
}
