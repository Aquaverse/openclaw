import { expect, it } from "vitest";
import type { CronJob } from "../api/types.ts";
import { defaultControlUiFeatureMethods } from "../test-helpers/control-ui-e2e-defaults.ts";
import { installMockGateway } from "../test-helpers/control-ui-e2e.ts";
import { cronListResponseFixture } from "../test-helpers/cron.ts";
import { agentRoster as createAgentRoster } from "./agent-roster.test-support.ts";
import {
  createControlUiE2eContextOptions,
  createControlUiE2eSuite,
} from "./control-ui-e2e-suite.test-support.ts";
import {
  cronJob,
  cronList,
  cronSidebarFeatureMethods,
  openAutomation,
  openAutomationActivity,
} from "./cron-fixtures.test-support.ts";

const suite = createControlUiE2eSuite({
  name: "Control UI automation run feedback ownership",
  startServerBeforeBrowser: true,
});

function job(id: string, name: string) {
  return cronJob(id, name, {
    configRevision: `synthetic-${id}`,
    payload: { kind: "systemEvent", text: "Synthetic run feedback check" },
  });
}

function cronResponses(jobs: CronJob[]) {
  return {
    "cron.list": cronListResponseFixture(cronList(jobs, `run-feedback-${jobs.length}`)),
    "cron.get": { cases: jobs.map((entry) => ({ match: { id: entry.id }, response: entry })) },
    "cron.runs": { entries: [], total: 0, offset: 0, limit: 50, hasMore: false },
    "cron.status": { enabled: true, jobs: jobs.length, triggersEnabled: true },
  };
}

suite.define(() => {
  it("tracks separate one-shot runs and opens history when the definition expires", async () => {
    await suite.withPage(createControlUiE2eContextOptions(), async ({ page }) => {
      const alpha = {
        ...job("one-shot", "Weekly report"),
        schedule: { kind: "at" as const, at: "2026-12-14T13:30:00Z" },
        state: { runningAtMs: 2000 },
      };
      const run = (runId: string, runAtMs: number) => ({
        jobId: alpha.id,
        action: "finished",
        runId,
        runAtMs,
        ts: runAtMs + 500,
        status: "ok",
        summary: runId,
      });
      const history = (entries: ReturnType<typeof run>[]) => ({
        entries,
        total: entries.length,
        limit: 50,
        offset: 0,
        hasMore: false,
      });
      const earlier = run("previous", 1000);
      const gateway = await installMockGateway(page, {
        featureMethods: cronSidebarFeatureMethods,
        methodResponses: {
          ...cronResponses([{ ...alpha, state: {} }]),
          "cron.runs": history([earlier]),
          "cron.run": { ok: true, enqueued: true, runId: "current" },
        },
      });
      await page.goto(suite.server.baseUrl + "new");
      const clock = page.locator('.sidebar-rail__pin[data-sidebar-entry="route:cron"] .nav-item');
      await expect.poll(() => clock.count()).toBe(1);
      await clock.click();
      await openAutomation(page, alpha.id);
      const status = page.locator(".cron-detail-meta .cron-detail-sub");
      await gateway.setMethodResponse("cron.get", alpha);
      await page.locator('[data-test-id="cron-run-now"]').click();
      const queued = page.getByRole("status").filter({ hasText: "Run queued" });
      await queued.waitFor();
      await gateway.emitGatewayEvent("cron", {
        jobId: alpha.id,
        action: "finished",
        runId: "previous",
        runAtMs: 1000,
      });
      await expect.poll(() => queued.count()).toBe(1);
      await gateway.emitGatewayEvent("cron", {
        jobId: alpha.id,
        action: "started",
        runId: "current",
        runAtMs: 2000,
      });
      await queued.waitFor({ state: "detached" });
      await expect.poll(() => status.textContent()).toContain("Running");
      await expect
        .poll(() => page.locator(".callout[role=status]").filter({ hasText: "Running" }).count())
        .toBe(1);
      await gateway.setMethodResponse("cron.runs", history([run("current", 2000), earlier]));
      await gateway.emitGatewayEvent("cron", {
        jobId: alpha.id,
        action: "finished",
        runId: "current",
        runAtMs: 2000,
      });
      await expect.poll(() => status.textContent()).toContain("Completed");
      await expect
        .poll(() => page.locator(".callout[role=status]").filter({ hasText: "Running" }).count())
        .toBe(0);
      const beforeMissing = await gateway.deferNext("cron.get", { id: alpha.id });
      await gateway.emitGatewayEvent("cron", { jobId: alpha.id, action: "removed" });
      await gateway.waitForRequest("cron.get", { match: { id: alpha.id }, after: beforeMissing });
      const missing = {
        code: "INVALID_REQUEST",
        message: "cron job not found: one-shot",
        details: { code: "CRON_JOB_NOT_FOUND", jobId: alpha.id },
      };
      await gateway.rejectDeferred("cron.get", missing);
      await page.locator('[data-panel-mode="activity"]').waitFor();
      await expect.poll(() => page.locator(".cron-run-entry").count()).toBe(2);
      expect(await page.getByRole("alert").textContent()).toContain("may have been removed");
      expect(await status.count()).toBe(0);
      const beforeDenied = await gateway.deferNext("cron.get", { id: alpha.id });
      await page.evaluate((id) => {
        window.history.pushState(null, "", "?job=" + id + "&run=current");
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, alpha.id);
      await gateway.waitForRequest("cron.get", { match: { id: alpha.id }, after: beforeDenied });
      await gateway.rejectDeferred("cron.get", { code: "FORBIDDEN", message: "forbidden" });
      await expect
        .poll(() => page.getByRole("alert").textContent())
        .toContain("does not have permission");
      expect(await page.locator('[data-test-id="cron-run-now"]').count()).toBe(0);
    });
  });

  it.each([
    { reason: "queued", selection: "same" },
    { reason: "error", selection: "other" },
    { reason: "queued", selection: "activity" },
    { reason: "error", selection: "activity" },
  ])("attributes $reason feedback with $selection selection", async ({ reason, selection }) => {
    await suite.withPage(createControlUiE2eContextOptions(), async ({ page }) => {
      const alpha = job("feedback-alpha", "Alpha synthetic automation");
      const beta = job("feedback-beta", "Beta synthetic automation");
      const selected = selection === "same" ? alpha : beta;
      const gateway = await installMockGateway(page, {
        featureMethods: cronSidebarFeatureMethods,
        methodResponses: cronResponses([alpha, beta]),
      });
      const message =
        reason === "error"
          ? "Synthetic run request unavailable"
          : "Run queued. Run ID: synthetic-run-alpha";
      const role = reason === "error" ? "alert" : "status";
      await page.goto(suite.server.baseUrl + "cron");
      await openAutomation(page, alpha.id);
      await gateway.deferNext("cron.run", { id: alpha.id, mode: "force" });
      const selectedRun = page.locator('[data-test-id="cron-run-now"]');
      await selectedRun.click();
      expect((await gateway.waitForRequest("cron.run")).params).toMatchObject({
        id: alpha.id,
        mode: "force",
      });
      if (selection === "activity") {
        await openAutomationActivity(page);
      } else {
        if (selection === "other") {
          await openAutomation(page, selected.id);
        }
        await expect.poll(() => selectedRun.isEnabled()).toBe(false);
        expect(await page.locator(".callout.danger").count()).toBe(0);
      }
      if (reason === "error") {
        await gateway.rejectDeferred("cron.run", { code: "UNAVAILABLE", message });
      } else {
        await gateway.resolveDeferred("cron.run", {
          ok: true,
          enqueued: true,
          runId: "synthetic-run-alpha",
        });
      }
      if (selection !== "activity") {
        await expect.poll(() => selectedRun.isEnabled()).toBe(true);
        expect(await page.locator(".cron-detail-title").textContent()).toContain(selected.name);
      } else {
        expect(await page.locator('[data-panel-mode="activity"]').count()).toBe(1);
      }
      await expect
        .poll(() => page.getByRole(role).filter({ hasText: message }).allTextContents())
        .toEqual([selection === "same" ? message : alpha.name + ": " + message]);
      expect(await page.locator(".callout.danger").count()).toBe(reason === "error" ? 1 : 0);
      expect(await gateway.getRequests("cron.run")).toHaveLength(1);
    });
  });

  it("clears the run notice when the route search changes", async () => {
    await suite.withPage(createControlUiE2eContextOptions(), async ({ page }) => {
      const alpha = job("feedback-alpha", "Alpha synthetic automation");
      await installMockGateway(page, {
        featureMethods: cronSidebarFeatureMethods,
        methodResponses: {
          ...cronResponses([alpha]),
          "cron.run": { ok: true, enqueued: true, runId: "synthetic-run-alpha" },
        },
      });
      await page.goto(`${suite.server.baseUrl}cron`);
      await openAutomation(page, alpha.id);
      await page.locator('[data-test-id="cron-run-now"]').click();
      const notice = page.getByRole("status").filter({ hasText: "Run queued" });
      await expect.poll(() => notice.count()).toBe(1);
      await page.evaluate((url) => {
        history.pushState(null, "", url);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, `${suite.server.baseUrl}cron?from=synthetic-link`);
      // A search without a job target keeps the open editor but retires its action feedback.
      await expect.poll(() => notice.count()).toBe(0);
      expect(await page.locator(".cron-detail-title").textContent()).toContain(alpha.name);
    });
  });

  it("announces a queued Run now on the agent Automations panel as status", async () => {
    await suite.withPage(createControlUiE2eContextOptions(), async ({ page }) => {
      const alpha = { ...job("feedback-alpha", "Alpha synthetic automation"), agentId: "main" };
      const gateway = await installMockGateway(page, {
        // The agent panel gates its automation reads and Run now on the advertised methods.
        featureMethods: [...defaultControlUiFeatureMethods, "cron.list", "cron.status", "cron.run"],
        methodResponses: {
          "agents.list": createAgentRoster({ main: "Main agent" }, "main", "agent"),
          "cron.list": cronResponses([alpha])["cron.list"],
          "cron.status": { enabled: true, jobs: 1, triggersEnabled: true },
          "cron.run": { ok: true, enqueued: true, runId: "synthetic-run-alpha" },
        },
      });
      await page.goto(`${suite.server.baseUrl}settings/agents/main/cron`);
      const row = page.locator(".settings-row").filter({ hasText: alpha.name });
      await row.getByRole("button", { name: "Run now" }).click();
      await gateway.waitForRequest("cron.run");
      await expect
        .poll(() => page.getByRole("status").filter({ hasText: "Run queued" }).allTextContents())
        .toEqual([`${alpha.name}: Run queued. Run ID: synthetic-run-alpha`]);
      expect(await page.locator("#agent-panel .callout.danger").count()).toBe(0);
    });
  });
});
