import { expect, it } from "vitest";
import { flush } from "../../test-helpers/solid-settle.ts";
import {
  createCronViewJob as createJob,
  renderCronView as renderView,
} from "./view.test-support.ts";

it("distinguishes automatic shutdown from a manual pause in detail", async () => {
  const job = createJob("auto-disabled", {
    enabled: false,
    state: {
      autoDisabled: { reason: "consecutive-failures", atMs: 10, consecutiveErrors: 10 },
      lastRunStatus: "error",
      lastError: "Provider rejected the request",
      lastDiagnosticSummary: "No response was recorded",
    },
  });
  const container = await renderView({ editingJob: job, detailTab: "history" });
  expect(container.querySelector('[data-test-id="cron-toggle-enabled"]')?.textContent).toContain(
    "Auto-disabled",
  );
  // The raw cause stays collapsed until asked for.
  expect(container.querySelector(".cron-error-details__text")).toBeNull();
  container
    .querySelector<HTMLButtonElement>('[data-test-id="cron-failure-details-toggle"]')!
    .click();
  flush();
  const warning = container.querySelector(".cron-failure-details");
  expect(warning?.textContent).toContain("Provider rejected the request");
  expect(warning?.textContent).toContain("No response was recorded");
  expect(warning?.textContent).toContain("Check for completed actions before running again");
  expect(warning?.textContent).not.toContain("Paused");
});

it("does not flag a manually paused historical error as an active failure", async () => {
  const job = createJob("paused", {
    enabled: false,
    state: { lastRunStatus: "error", lastError: "Historical failure" },
  });
  const container = await renderView({ editingJob: job, detailTab: "history" });
  expect(container.querySelector('[data-test-id="cron-toggle-enabled"]')?.textContent).toContain(
    "Paused",
  );
  expect(container.querySelector(".cron-failure-details")).toBeNull();
});

it("does not imply that a recurring failure with a next run has stopped", async () => {
  const job = createJob("recurring", {
    state: {
      lastRunStatus: "error",
      nextRunAtMs: Date.UTC(2026, 10, 5),
      lastError: "Temporary provider failure",
    },
  });
  const container = await renderView({ editingJob: job, detailTab: "history" });
  const warning = container.querySelector(".cron-failure-details");
  expect(warning?.textContent).toContain("Next run is scheduled");
  expect(warning?.textContent).not.toContain("No further run");
  expect(warning?.textContent).not.toContain("will not retry");
});

it.each(["error", "ok"] as const)(
  "shows the active run instead of the previous %s result",
  async (lastRunStatus) => {
    const job = createJob("running", {
      state: {
        lastRunStatus,
        lastRunAtMs: 1,
        lastDurationMs: 5,
        runningAtMs: 10,
        lastError: "Previous failure",
        lastMeaningfulResult: { outcome: "needs_attention", summary: "Previous update", atMs: 6 },
      },
    });
    const container = await renderView({ editingJob: job, detailTab: "history" });
    expect(container.querySelector(".cron-failure-details")).toBeNull();
    expect(container.textContent).not.toContain("No further run");
    expect(container.textContent).not.toContain("Previous update");
    expect(
      container.querySelector('.cron-page--detail .callout[role="status"]')?.textContent,
    ).toContain("Running · Started at");
    expect(
      container.querySelector<HTMLButtonElement>('[data-test-id="cron-run-now"]')?.disabled,
    ).toBe(true);
  },
);

it("shows the deferred retry instead of the previous failure", async () => {
  const job = createJob("waiting", {
    state: {
      lastRunStatus: "error",
      lastRunAtMs: 3,
      nextRunAtMs: 8,
      admissionDeferred: { reason: "Agent is busy", attempts: 2, sinceMs: 9, retryAtMs: 10000 },
    },
  });
  const view = await renderView({ editingJob: job, detailTab: "history" });
  expect(view.querySelector(".cron-failure-details")).toBeNull();
  expect(view.querySelector('.callout[role="status"]')?.textContent).toContain("Automatic retry");
});
it.each([10, 5])("shows only the matching execution phase at %i", async (atMs) => {
  const job = createJob("phase", { state: { runningAtMs: 10 } });
  const view = await renderView({
    editingJob: { ...job, executionPhase: { atMs, phase: "tool_execution_started" } },
    detailTab: "history",
  });
  expect(
    view.querySelector('.callout[role="status"]')?.textContent?.includes("Running a tool"),
  ).toBe(atMs === 10);
});
