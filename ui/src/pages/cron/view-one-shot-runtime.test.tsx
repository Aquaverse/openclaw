import { createSignal } from "solid-js";
import { expect, it, onTestFinished, vi } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { formatDateTimeLocal } from "../../lib/cron/form-schedule.ts";
import { jobToForm } from "../../lib/cron/form.ts";
import { formatMs } from "../../lib/format.ts";
import { DEFAULT_CRON_FORM } from "../../test-helpers/cron.ts";
import { mountSolid } from "../../test-helpers/mount-solid.ts";
import { flush, waitForSolid } from "../../test-helpers/solid-settle.ts";
import { describeJobNextRun } from "./view-job-status.tsx";
import { createCronViewJob, createCronViewProps, createCronViewRun } from "./view.test-support.ts";
import { CronView } from "./view.tsx";

it("keeps the configured occurrence while runtime refreshes, pauses, runs, or completes", async () => {
  const at = "2026-10-30T12:00:56.789Z";
  const next = Date.parse("2026-10-30T12:10:00Z");
  const job = createCronViewJob("continuation", {
    schedule: { kind: "at", at },
    state: { nextRunAtMs: next },
  });
  const [props, setProps] = createSignal(
    createCronViewProps({ editingJob: job, form: jobToForm(job, DEFAULT_CRON_FORM) }),
  );
  const { container } = mountSolid(() => <CronView {...props()} />);
  await vi.dynamicImportSettled();
  await waitForSolid(() =>
    expect(container.querySelector(".cron-schedule-summary")).not.toBeNull(),
  );
  const summary = () => container.querySelector(".cron-schedule-summary")?.textContent;
  const refresh = () => {
    setProps((previous) => ({ ...previous }));
    flush();
  };
  expect(summary()).toContain(`Next activity at ${formatMs(next)}`);
  const input = container.querySelector<HTMLInputElement>("#cron-schedule-at")!;
  expect(input.value).toBe(formatDateTimeLocal(at));
  for (const [state, enabled, expected] of [
    [{ nextRunAtMs: next + 60_000 }, true, `Next activity at ${formatMs(next + 60_000)}`],
    [{ nextRunAtMs: next, runningAtMs: next }, true, "Running"],
    [{ nextRunAtMs: next }, false, "Paused"],
    [{}, true, "No next run scheduled"],
  ] as const) {
    job.state = state;
    job.enabled = enabled;
    refresh();
    expect(summary()).toContain(expected);
    expect(container.querySelector("#cron-schedule-at")).toBe(input);
    expect(input.value).toBe(formatDateTimeLocal(at));
  }
  const draft = formatDateTimeLocal("2026-11-01T12:00:00Z");
  setProps((previous) => ({ ...previous, form: { ...previous.form, scheduleAt: draft } }));
  flush();
  expect(summary()).toContain("Runs once at");
  expect(summary()).not.toContain("No next run scheduled");
});

it("shows localized local time and default reasoning in a Chinese one-shot form", async () => {
  onTestFinished(() => i18n.setLocale("en"));
  await i18n.setLocale("zh-CN");
  const props = createCronViewProps({
    createOpen: true,
    form: { ...DEFAULT_CRON_FORM, scheduleKind: "at", payloadKind: "agentTurn" },
  });
  const { container } = mountSolid(() => <CronView {...props} />);
  await vi.dynamicImportSettled();
  await waitForSolid(() => {
    expect(container.querySelector("#cron-schedule-at")?.getAttribute("title")).toContain(
      "本地时区",
    );
    expect(container.querySelector(".cron-tray-input-note")?.textContent).toContain("本地时间");
    expect(container.textContent).toContain("默认");
    expect(container.textContent).not.toContain("Default");
    expect(i18n.t("common.disconnectImpact")).toMatch(/对话.*定时任务.*凭据.*令牌/);
  });
});

it.each([true, false])(
  "uses the matching delivery outcome in schedule details (running=%s)",
  async (running) => {
    const at = "2026-10-30T12:00:00Z";
    const runAtMs = Date.parse(at);
    const job = createCronViewJob("delivery", {
      schedule: { kind: "at", at },
      state: running ? { runningAtMs: runAtMs } : { lastRunAtMs: runAtMs, lastRunStatus: "ok" },
    });
    const props = createCronViewProps({
      editingJob: job,
      form: jobToForm(job, DEFAULT_CRON_FORM),
      runs: [
        {
          ts: runAtMs + 1,
          action: "finished",
          jobId: job.id,
          runAtMs,
          status: "ok",
          completionStatus: "failed",
          deliveryStatus: "not-delivered",
          deliveryError: "No destination",
        },
      ],
    });
    const { container } = mountSolid(() => <CronView {...props} />);
    await vi.dynamicImportSettled();
    await waitForSolid(() =>
      expect(container.querySelector(".cron-schedule-summary")).not.toBeNull(),
    );
    const summary = container.querySelector(".cron-schedule-summary")?.textContent;
    expect(summary).toContain("Not delivered");
    expect(summary).not.toContain("Completed");
  },
);

it("keeps saved delivery failure when history is filtered and ignores a prior occurrence", () => {
  const job = createCronViewJob("delivery", {
    schedule: { kind: "at", at: "2026-10-30T12:00:00Z" },
    state: {
      lastRunAtMs: 200,
      lastRunStatus: "ok",
      lastDeliveryStatus: "not-delivered",
      lastDeliveryError: "No destination",
    },
  });
  const previous = createCronViewRun({
    jobId: job.id,
    runAtMs: 100,
    completionStatus: "succeeded",
  });
  expect(describeJobNextRun(job, true, [previous])).toBe("Not delivered");
  job.state.deliverySuppressionReason = "silent";
  expect(describeJobNextRun(job)).toBe("Completed");
  job.state.runningAtMs = 300;
  expect(describeJobNextRun(job, true, [previous])).toBe("Running");
});
