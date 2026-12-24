import type { Page } from "playwright";
import { expect } from "vitest";
import type { CronJob, CronJobsListResult } from "../api/types.ts";
import { defaultControlUiFeatureMethods } from "../test-helpers/control-ui-e2e-defaults.ts";
import { cronJobsListResponse } from "../test-helpers/cron.ts";

export { createCronRunsResult as cronRuns } from "../test-helpers/cron.ts";

export function cronJob(id: string, name: string, overrides: Partial<CronJob> = {}): CronJob {
  return {
    id,
    name,
    enabled: true,
    createdAtMs: 0,
    updatedAtMs: 0,
    schedule: { kind: "every", everyMs: 60_000 },
    sessionTarget: "main",
    wakeMode: "next-heartbeat",
    payload: { kind: "systemEvent", text: "Synthetic automation" },
    state: {},
    ...overrides,
  };
}

export function cronList(
  jobs: CronJob[],
  snapshotRevision: string,
  pagination: Partial<Omit<CronJobsListResult, "jobs" | "snapshotRevision">> = {},
): CronJobsListResult {
  return cronJobsListResponse(jobs, { snapshotRevision, ...pagination });
}

/** The Automations sidebar lists automations only when the Gateway advertises cron.list. */
export const cronSidebarFeatureMethods = [...defaultControlUiFeatureMethods, "cron.list"];

export async function showScheduleOverview(page: Page) {
  const back = page.locator('[data-test-id="cron-back"]');
  const overview = page.locator(".schedule-board");
  await overview.or(back).first().waitFor();
  if (await back.isVisible()) {
    await back.click();
  }
  await overview.waitFor();
}
export async function automationRow(page: Page, id: string) {
  await showScheduleOverview(page);
  const row = page.locator('[data-test-id="schedule-open-' + id + '"]');
  await row.waitFor();
  return row;
}
export async function openAutomation(page: Page, id: string) {
  const row = await automationRow(page, id);
  const name = (await row.locator("strong").textContent())?.trim();
  await row.click();
  await expect
    .poll(() => page.locator('.cron-page[data-panel-mode="job"] .cron-detail-title').textContent())
    .toBe(name);
  return row;
}

/** Opens an automation's settings as a person does: its row, then Edit on the prompt. */
export async function editAutomation(page: Page, id: string) {
  const row = await openAutomation(page, id);
  await page.locator('[data-test-id="cron-edit"]').click();
  await page.locator("fieldset.cron-editor").waitFor();
  return row;
}

/** Opens every automation's runs from the schedule overview. */
export async function openAutomationActivity(page: Page) {
  await showScheduleOverview(page);
  await page.locator('[data-test-id="schedule-activity"]').click();
  await page.locator('.cron-page[data-panel-mode="activity"]').waitFor({ state: "visible" });
}

/** Opens Run history by its address; without an automation, Automations has no sidebar. */
export async function openRunHistoryByAddress(page: Page, baseUrl: string) {
  await page.goto(`${baseUrl}cron?activity`);
  await page.locator('.cron-page[data-panel-mode="activity"]').waitFor({ state: "visible" });
}
