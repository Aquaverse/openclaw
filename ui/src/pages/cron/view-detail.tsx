import { createMemo, Show } from "solid-js";
import type { CronJob } from "../../api/types.ts";
import { highlightCodeHtml } from "../../components/markdown-code-blocks.ts";
import { Icon } from "../../components/solid/icon.tsx";
import { SanitizedHtml } from "../../components/solid/sanitized-html.tsx";
import { SettingsPage } from "../../components/solid/settings-ui.tsx";
import {
  isCronJobActiveFailure,
  isCronJobRunning,
  resolveCronJobLastRunStatus,
} from "../../lib/cron-status.ts";
import { jobToForm } from "../../lib/cron/form.ts";
import type { CronDetailJob } from "../../lib/cron/types.ts";
import { formatMs } from "../../lib/format.ts";
import { formatCronCadence } from "../../lib/presenter.ts";
import { getLocale, t } from "../../lib/reactive/i18n.ts";
import { productShellPolicy } from "../../product-shell-policy.ts";
import { failedRunId } from "./route-model.ts";
import { describeClock } from "./schedule-clock.tsx";
import { SchedulePreview, nextRunLabel } from "./schedule-preview.tsx";
import { FailureDetails } from "./view-attention.tsx";
import {
  AdminRequired,
  BackRow,
  ErrorBanner,
  EnabledSwitch,
  JobMenu,
  NoticeBanner,
} from "./view-controls.tsx";
import { Editor, EditorActions } from "./view-editor.tsx";
import {
  checkOutcomeLabel,
  finishedOccurrence,
  describeJobNextRun,
  describeJobSchedule,
  TriggerIndicator,
} from "./view-job-status.tsx";
import { RunHistory } from "./view-runs.tsx";
import { CronSuggestionLists } from "./view-suggestions.tsx";
import type { CronProps, CronPanelMode } from "./view-types.ts";
export function ScheduleDialog(props: CronProps & { mode: CronPanelMode }) {
  const title = () => t(props.editingJob ? "cron.detail.edit" : "cron.detail.newTitle");
  return (
    <openclaw-modal-dialog
      label={title()}
      style={{ "--openclaw-modal-width": "min(720px, calc(100vw - 32px))" }}
      onModal-cancel={(event: Event) => {
        if (props.busy) {
          event.preventDefault();
        } else {
          props.onClosePanel();
        }
      }}
    >
      <div class="oc-dialog schedule-dialog">
        <div class="oc-dialog__header">
          <h2 class="oc-dialog__title">{title()}</h2>
          <button
            class="btn oc-dialog__close"
            aria-label={t("common.close")}
            disabled={props.busy}
            onClick={() => props.onClosePanel()}
          >
            <Icon name="x" />
          </button>
        </div>
        <div class="oc-dialog__body">
          <section
            class={["cron-page schedule-detail", { "cron-page--create": props.mode === "create" }]}
            data-panel-mode={props.mode}
          >
            <AdminRequired {...props} />
            <ErrorBanner error={props.error} reads={props.reads} />
            <NoticeBanner notice={props.notice} />
            <div class="cron-tab-panel">
              <Editor {...props} dialog />
              <CronSuggestionLists {...props} />
            </div>
          </section>
        </div>
        <div class="oc-dialog__footer">
          <EditorActions {...props} onCancel={() => props.onClosePanel()} />
        </div>
      </div>
    </openclaw-modal-dialog>
  );
}

export function DetailView(
  props: CronProps & {
    mode: CronPanelMode;
  },
) {
  // Status refresh updates the selected job's runtime facts in place.
  const selectedJob = createMemo(
    () => (props.mode === "job" ? (props.editingJob ?? undefined) : undefined),
    { equals: false },
  );
  // A saved automation opens on its prompt and history; Edit (the settings tab) swaps in the form.
  const editing = () => props.mode !== "job" || props.detailTab !== "history";
  const currentNotice = () => {
    const job = selectedJob();
    return !job || editing() || finishedOccurrence(job, props.runs) ? null : runNotice(job);
  };
  const failedJob = () => {
    const job = selectedJob();
    return job && !isCronJobRunning(job) && isCronJobActiveFailure(job) ? job : undefined;
  };
  const conditionActivity = () => {
    const job = selectedJob();
    return job?.trigger
      ? {
          checkCount: job.state?.triggerEvalCount ?? 0,
          lastCheckedAtMs: job.state?.lastTriggerEvalAtMs,
          lastFiredAtMs: job.state?.lastTriggerFireAtMs,
        }
      : undefined;
  };
  return (
    <section
      class={[
        "cron-page cron-page--detail",
        {
          "schedule-detail": productShellPolicy.userAutomationsOnly,
          "cron-page--create": props.mode === "create",
        },
      ]}
      data-panel-mode={props.mode}
      data-view={editing() ? "edit" : "detail"}
    >
      <SettingsPage>
        <BackRow {...props} />
        <DetailHeader
          {...props}
          mode={props.mode}
          editing={editing()}
          selectedJob={selectedJob()}
        />
        <AdminRequired {...props} />
        <ErrorBanner error={props.error} reads={editing() ? props.reads : undefined} />
        <NoticeBanner notice={props.notice} />
        <NoticeBanner notice={currentNotice()} />
        <div id="cron-detail-panel" class="cron-tab-panel">
          {editing() ? (
            <>
              <Editor {...props} mode={props.mode} />
              <CronSuggestionLists {...props} />
            </>
          ) : (
            <Show when={selectedJob()} keyed>
              {(job) => (
                <>
                  <SavedPrompt {...props} job={job} />
                  <Show when={failedJob()}>
                    {(failed) => (
                      <FailureDetails
                        job={failed()}
                        onReviewRun={(() => {
                          // Review opens the failed run in the history below; without one there is none.
                          const runId = failedRunId(failed());
                          return runId ? () => props.onSelectJob(failed(), runId) : undefined;
                        })()}
                      />
                    )}
                  </Show>
                  <RunHistory
                    {...props}
                    title={t("cron.detail.historyTitle")}
                    conditionActivity={conditionActivity()}
                  />
                </>
              )}
            </Show>
          )}
        </div>
      </SettingsPage>
    </section>
  );
}
// A new occurrence retains the previous outcome until it settles.
function runNotice(job: CronDetailJob): string | null {
  if (isCronJobRunning(job)) {
    const started = `${t("cron.runs.runStatusRunning")} · ${t("cron.runEntry.runAt")} ${formatMs(job.state.runningAtMs)}`;
    const progress = job.executionPhase;
    if (!progress || progress.atMs !== job.state.runningAtMs) {
      return started;
    }
    const phase = progress.phase;
    const label =
      phase === "tool_execution_started"
        ? ["正在调用工具", "Running a tool", "Werkzeug wird ausgeführt"]
        : phase === "assistant_output_started"
          ? ["正在生成回复", "Generating a response", "Antwort wird erstellt"]
          : ["turn_accepted", "process_spawned", "model_call_started"].includes(phase)
            ? ["正在等待模型", "Waiting for model", "Warten auf das Modell"]
            : ["正在准备任务", "Preparing task", "Aufgabe wird vorbereitet"];
    const locale = getLocale();
    return started + " · " + label[locale.startsWith("zh") ? 0 : locale === "de" ? 2 : 1];
  }
  const waiting = job.state?.admissionDeferred;
  if (job.enabled && waiting) {
    const retry = getLocale().startsWith("zh")
      ? "自动重试时间"
      : getLocale() === "de"
        ? "Automatischer Neuversuch"
        : "Automatic retry";
    return retry + " · " + formatMs(waiting.retryAtMs);
  }
  const label = checkOutcomeLabel(resolveCronJobLastRunStatus(job));
  return label ? `${label} · ${job.state.lastMeaningfulResult?.summary}` : null;
}

function DetailHeader(
  props: CronProps & {
    mode: CronPanelMode;
    editing: boolean;
    selectedJob?: CronJob;
  },
) {
  const title = () =>
    props.mode === "job"
      ? (props.selectedJob?.displayName ?? props.selectedJob?.name ?? props.form.name)
      : t("cron.detail.newTitle");
  const reading = () => props.mode === "job" && !props.editing;
  const description = () => (reading() ? props.selectedJob?.description?.trim() : undefined);
  // Header describes the SAVED job (schedule + next run); the form's live
  // summary describes unsaved edits, so the two never contradict each other.
  // The cadence reads as the Automations sidebar does ("Daily"); event triggers keep their source.
  const subtitle = () => {
    const job = props.selectedJob;
    return reading() && job
      ? `${
          job.schedule.kind === "event" ? describeJobSchedule(job) : formatCronCadence(job)
        } · ${describeJobNextRun(job, false, props.runs)}`
      : undefined;
  };
  return (
    <div class="cron-detail-header">
      <div class="cron-detail-header__copy">
        <h1 class="cron-detail-title">{title()}</h1>
        {subtitle() ? (
          <div class="cron-detail-meta">
            <span class="cron-detail-sub">{subtitle()}</span>
            {props.selectedJob?.trigger ? <TriggerIndicator /> : undefined}
          </div>
        ) : undefined}
        {description() ? (
          <div class="cron-detail-description" data-test-id="cron-detail-description">
            {description()}
          </div>
        ) : undefined}
      </div>
      <Show when={props.mode === "job" ? props.selectedJob : undefined} keyed>
        {(job) => (
          <div class="cron-detail-actions">
            {props.canManage ? <EnabledSwitch {...props} job={job} /> : undefined}
            {props.editing ? (
              <EditorActions {...props} mode="job" onCancel={() => props.onCancelEdit()} />
            ) : props.canManage ? (
              <>
                <button
                  type="button"
                  class="btn btn--sm cron-run-now"
                  data-test-id="cron-run-now"
                  disabled={
                    props.busy ||
                    !props.connected ||
                    (isCronJobRunning(job) && !finishedOccurrence(job, props.runs))
                  }
                  onClick={() => props.onRun(job)}
                >
                  <Icon name="play" /> {t("cron.actions.runNow")}
                </button>
                <JobMenu
                  {...props}
                  job={job}
                  onEdit={
                    productShellPolicy.userAutomationsOnly
                      ? () => props.onDetailTabChange("settings")
                      : undefined
                  }
                />
              </>
            ) : undefined}
          </div>
        )}
      </Show>
    </div>
  );
}
/** The saved prompt, read-only, on the composer's sheet; the tray says when and how it runs. */
function SavedPrompt(props: CronProps & { job: CronJob }) {
  const saved = createMemo(() => jobToForm(props.job, props.form));
  const delivery = () => {
    const mode = saved().deliveryMode;
    return mode === "announce"
      ? t("cron.form.announceDefault")
      : mode === "webhook"
        ? t("cron.form.webhookPost")
        : mode === "none"
          ? t("cron.form.noneInternal")
          : undefined;
  };
  const cadence = () => {
    const schedule = props.job.schedule;
    const simple = schedule.kind === "cron" && describeClock(schedule.expr);
    return simple && schedule.kind === "cron"
      ? simple + (schedule.tz ? " · " + schedule.tz : "")
      : describeJobSchedule(props.job);
  };
  const facts = () =>
    [
      productShellPolicy.userAutomationsOnly ? undefined : describeJobSchedule(props.job),
      saved().payloadKind === "agentTurn"
        ? saved().payloadModel || t("quickSettings.model.default")
        : undefined,
      productShellPolicy.userAutomationsOnly ? undefined : delivery(),
    ].filter(Boolean);
  return (
    <div class="cron-prompt" data-test-id="cron-saved-prompt">
      <Show when={productShellPolicy.userAutomationsOnly}>
        <dl class="schedule-facts">
          <div>
            <dt>{t("cron.jobs.schedule")}</dt>
            <dd>{cadence()}</dd>
          </div>
          <div>
            <dt>{nextRunLabel()}</dt>
            <dd>
              {describeJobNextRun(props.job, true, props.runs)}
              <SchedulePreview job={props.job} />
            </dd>
          </div>
          <div>
            <dt>{t("cron.runs.delivery")}</dt>
            <dd>{delivery() ?? t("common.na")}</dd>
          </div>
        </dl>
      </Show>
      <div class="cron-prompt__sheet">
        {saved().payloadLocked ? (
          <pre class="code-block cron-payload-code cron-payload-code--saved" tabindex="0">
            <SanitizedHtml
              tag="code"
              class="hljs"
              html={highlightCodeHtml(
                saved().payloadText,
                saved().payloadKind === "script" ? "javascript" : "bash",
              )}
            />
          </pre>
        ) : (
          <div
            class="cron-prompt__saved-text"
            tabindex="0"
            role="region"
            aria-label={t("cron.form.promptPreview")}
          >
            {saved().payloadText}
          </div>
        )}
      </div>
      <div class="cron-prompt__tray">
        <div class="cron-prompt__controls">
          <span class="cron-prompt__clock" aria-hidden="true">
            <Icon name="clock" />
          </span>
          <span class="cron-prompt__facts">{facts().join(" · ")}</span>
          <button
            type="button"
            class="btn btn--sm cron-prompt__edit"
            data-test-id="cron-edit"
            onClick={() => props.onDetailTabChange("settings")}
          >
            <Icon name={props.canManage ? "pencil" : "settings"} />{" "}
            {t(props.canManage ? "cron.detail.edit" : "cron.detail.settingsTab")}
          </button>
        </div>
      </div>
    </div>
  );
}
