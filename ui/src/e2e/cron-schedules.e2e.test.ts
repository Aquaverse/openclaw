import path from "node:path";
import { expect, it } from "vitest";
import { createControlUiE2eArtifactDir } from "../test-helpers/control-ui-e2e-artifacts.ts";
import { installMockGateway } from "../test-helpers/control-ui-e2e.ts";
import { installNativePluginMockGateway } from "../test-helpers/control-ui-plugin-e2e.ts";
import {
  createCronJob,
  cronListResponseFixture,
  cronJobsListResponse,
  createCronRunsResult,
} from "../test-helpers/cron.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";
import { cronSidebarFeatureMethods } from "./cron-fixtures.test-support.ts";
const suite = createControlUiE2eSuite({
  name: "Schedules",
  startServerBeforeBrowser: true,
  unavailableMessage: () => "Chromium required",
});
suite.define(() => {
  it("dismisses the session panel across desktop workspaces and automations", async () => {
    await suite.withPage(
      { locale: "zh-CN", viewport: { width: 1280, height: 820 } },
      async ({ page }) => {
        await installNativePluginMockGateway(page, {
          nativePlugins: [
            {
              pluginId: "nexus-agent-core",
              rootDir: path.resolve("extensions/nexus-agent-core"),
              source: "./browser/index.ts",
            },
          ],
          featureMethods: [...cronSidebarFeatureMethods],
        });
        await page.goto(suite.server.baseUrl + "new");
        const sidebar = page.locator("openclaw-app-sidebar .sidebar-shell");
        await sidebar.waitFor({ state: "visible" });
        for (const key of [
          "connections",
          "dashboard",
          "work",
          "people",
          "library",
          "connections",
        ]) {
          const link = page.locator(`[data-rail-navigation="nexus-agent-core/${key}"] a`);
          const href = await link.getAttribute("href");
          await link.click();
          await expect.poll(() => page.url()).toBe(new URL(href!, page.url()).href);
          await sidebar.waitFor({ state: "hidden" });
          expect(await page.locator("openclaw-app-sidebar[data-peek]").count()).toBe(0);
        }
        await page.locator('[data-sidebar-entry="route:cron"] a').click();
        await page.locator("openclaw-cron-page").waitFor();
        await sidebar.waitFor({ state: "hidden" });
      },
    );
  });

  it("resumes an automation link on a suspended hello without running it", async () => {
    const dir = createControlUiE2eArtifactDir("automation-resume");
    await suite.withPage(
      { locale: "zh-CN", viewport: { width: 1280, height: 820 } },
      async ({ page }) => {
        const job = createCronJob("daily", "每日工作简报");
        const gateway = await installNativePluginMockGateway(page, {
          nativePlugins: [
            {
              pluginId: "nexus-agent-core",
              rootDir: path.resolve("extensions/nexus-agent-core"),
              source: "./browser/index.ts",
            },
          ],
          awaitInitialRoster: false,
          gatewaySuspensionPhase: "prepared",
          featureMethods: [...cronSidebarFeatureMethods],
          methodResponses: {
            "cron.list": cronListResponseFixture(cronJobsListResponse([job])),
            "cron.get": job,
            "cron.runs": createCronRunsResult([]),
            "cron.status": { enabled: true, jobs: 1 },
          },
        });
        await page.goto(suite.server.baseUrl + "automations?job=daily");
        await page.locator("openclaw-cron-page").waitFor();
        await page.locator(".schedule-blank").waitFor();
        expect(await page.getByText("暂无自动化", { exact: true }).count()).toBe(0);
        await page.screenshot({ path: path.join(dir, "paused.png") });
        expect(await gateway.getRequests("cron.get")).toHaveLength(0);
        expect(await gateway.getRequests("plugins.controlUi.list")).toHaveLength(0);
        await gateway.emitGatewayEvent("gateway.suspension", { phase: "accepting" });
        await gateway.waitForRequest("plugins.controlUi.list");
        await gateway.waitForRequest("cron.get");
        await page.locator('[data-test-id="cron-back"]').waitFor();
        await page.locator("[data-rail-navigation] a").nth(4).waitFor({ timeout: 8000 });
        await page.screenshot({ path: path.join(dir, "resumed.png") });
        expect(await gateway.getRequests("cron.run")).toHaveLength(0);
        expect(await gateway.getRequests("cron.update")).toHaveLength(0);
        expect(await gateway.getRequests("chat.send")).toHaveLength(0);
      },
    );
  });

  it("opens preset and edit dialogs over the list and updates only the selected job", async () => {
    const dir = createControlUiE2eArtifactDir("schedules");
    await suite.withPage(
      { locale: "zh-CN", viewport: { width: 1366, height: 850 } },
      async ({ page }) => {
        const jobs = [
          "午间邮件摘要",
          "每日工作简报",
          "准备季度复盘材料",
          "周五经营周报草稿",
          "跟进项目进度",
        ].map((name, i) =>
          createCronJob(String(i + 1), name, {
            enabled: i !== 4,
            sessionTarget: i === 0 ? "session:agent:main:dashboard:demo" : "isolated",
            payload: { kind: "agentTurn", message: "run", timeoutSeconds: 480 },
            delivery: { mode: "none" },
            schedule: {
              kind: "cron",
              expr: ["0 12 * * *", "30 8 * * 1-5", "0 10 * * 3", "0 16 * * 5", "0 9 * * *"][i]!,
            },
            state: {
              nextRunAtMs: Date.now() + (i + 1) * 3600000,
              lastRunAtMs: Date.now() - 3600000,
              lastRunStatus: i === 2 ? "error" : "ok",
            },
          }),
        );
        const gateway = await installMockGateway(page, {
          featureMethods: [...cronSidebarFeatureMethods, "controlUi.sessionPreview"],
          methodResponses: {
            "controlUi.sessionPreview": {
              status: "ok",
              sessionKey: "agent:main:dashboard:demo",
              title: "工作简报讨论",
            },
            "cron.list": cronListResponseFixture(cronJobsListResponse(jobs)),
            "cron.get": jobs[0],
            "cron.run": { ok: true, ran: true },
            "cron.update": { ...jobs[0], enabled: false },
            "cron.runs": createCronRunsResult([]),
            "cron.status": { enabled: true, jobs: 5 },
          },
        });
        await page.goto(suite.server.baseUrl + "cron");
        await page.locator("openclaw-cron-page").waitFor();
        await expect.poll(() => page.locator(".schedule-card").count()).toBe(5);
        await page.screenshot({ path: path.join(dir, "overview.png") });
        const clock = page.locator('[data-sidebar-entry="route:cron"] a');
        await clock.hover();
        // Keep the pointer over the clock beyond the rail's 300 ms peek delay.
        await page.waitForTimeout(550);
        await page.screenshot({ path: path.join(dir, "clock-hover.png"), animations: "disabled" });
        expect(await page.locator("openclaw-app-sidebar[data-peek]").count()).toBe(0);
        await clock.click();
        await page.locator(".schedule-board").waitFor();
        expect(await gateway.getRequests("cron.list")).toMatchObject([
          { params: { userJobsOnly: true } },
        ]);
        await gateway.deferNext("cron.status");
        await gateway.emitGatewayEvent("cron", {});
        await expect.poll(async () => (await gateway.getRequests("cron.status")).length).toBe(2);
        await page.locator(".schedule-tabs button").last().click();
        await page.locator('.schedule-card[data-status="attention"]').waitFor();
        expect(await page.locator(".schedule-card").count()).toBe(1);
        await page.locator(".schedule-tabs button").first().click();
        await page.locator(".schedule-open").first().click();
        await page.locator(".cron-page--detail").waitFor();
        await gateway.resolveDeferred("cron.status", { enabled: true, jobs: 5 });
        expect(await page.locator(".schedule-facts .schedule-following time").count()).toBe(3);
        await page.screenshot({ path: path.join(dir, "detail.png") });
        await page.locator('[data-test-id="cron-edit"]').click();
        await page.locator(".cron-prompt__name").waitFor();
        await page.screenshot({ animations: "disabled", path: path.join(dir, "settings.png") });
        const controls = page.locator(".cron-prompt__run-controls > [title]");
        expect(await controls.count()).toBe(2);
        const boxes = await controls.evaluateAll((nodes) =>
          nodes.map((node) => node.getBoundingClientRect().toJSON()),
        );
        expect(boxes[0].top).toBe(boxes[1].top);
        expect(boxes[0].right).toBeLessThan(boxes[1].left);
        await expect
          .poll(() => page.locator(".cron-editor-card openclaw-select-picker").allTextContents())
          .toEqual([expect.stringContaining("main"), expect.stringContaining("工作简报讨论")]);
        expect(await page.locator(".cron-advanced").count()).toBe(0);
        await page.locator('[data-test-id="cron-cancel"]').click();
        await page.locator('[data-test-id="cron-back"]').click();
        await page.locator(".schedule-board").waitFor();
        for (const width of [1280, 820, 400]) {
          await page.setViewportSize({ width, height: 860 });
          await page.screenshot({ path: path.join(dir, width + ".png") });
          expect(
            await page
              .locator(".schedule-board")
              .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
          ).toBe(true);
        }
        await page.locator(".schedule-presets button").first().click();
        const dialog = page.getByRole("dialog");
        await dialog.locator(".cron-page--create").waitFor({ timeout: 3000 });
        expect(await page.locator(".schedule-board").count()).toBe(1);
        expect(await dialog.locator(".cron-advanced").count()).toBe(0);
        expect(await dialog.locator(".schedule-following time").count()).toBe(3);
        expect(await dialog.locator(".cron-prompt__name").inputValue()).toBe("每日工作简报");
        expect(await dialog.locator(".schedule-clock input").inputValue()).toBe("08:30");
        expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await page.locator(".schedule-clock select").selectOption("*");
        await page.locator(".schedule-clock input").fill("09:45");
        await page.locator(".schedule-clock input").blur();
        await page.locator(".cron-schedule-summary").filter({ hasText: "09:45" }).waitFor();
        await expect
          .poll(() => dialog.locator(".schedule-following time").allTextContents())
          .toEqual([
            expect.stringContaining("09:45"),
            expect.stringContaining("09:45"),
            expect.stringContaining("09:45"),
          ]);
        await page.screenshot({ animations: "disabled", path: path.join(dir, "editor.png") });
        await page.locator('[data-test-id="cron-cancel"]').click();
        await page.locator(".schedule-board").waitFor();
        expect(await gateway.getRequests("cron.add")).toHaveLength(0);
        await dialog.waitFor({ state: "hidden" });
        await page.setViewportSize({ width: 1280, height: 860 });
        await page.locator(".schedule-card .cron-job-menu__trigger").first().click();
        const items = page.locator(".cron-job-menu__item:visible");
        await items.first().waitFor();
        expect(await items.allTextContents()).toEqual(["编辑", "删除"]);
        await items.first().click();
        await dialog.locator('[data-panel-mode="job"]').waitFor();
        expect(await dialog.locator(".cron-advanced").count()).toBe(0);
        expect(await dialog.locator(".schedule-following time").count()).toBe(3);
        await page.screenshot({ animations: "disabled", path: path.join(dir, "edit-dialog.png") });
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        expect(await gateway.getRequests("cron.update")).toHaveLength(0);
        await page.locator(".schedule-card .cron-job-menu__trigger").first().click();
        await items.first().click();
        await dialog.locator(".cron-prompt__name").fill("调整午间邮件摘要");
        await dialog.locator('[data-test-id="cron-submit"]').click({ timeout: 5000 });
        const update = (await gateway.waitForRequest("cron.update")).params;
        expect(update).toMatchObject({
          id: "1",
          patch: {
            name: "调整午间邮件摘要",
            sessionTarget: "session:agent:main:dashboard:demo",
            delivery: { mode: "none" },
            payload: { kind: "agentTurn", timeoutSeconds: 480 },
          },
        });
        await dialog.waitFor({ state: "hidden", timeout: 5000 });
        expect(await gateway.getRequests("cron.add")).toHaveLength(0);
        await page.locator(".schedule-play").first().click();
        await gateway.waitForRequest("cron.run", { match: { id: "1", mode: "force" } });
        await page
          .locator('[data-test-id="cron-row-toggle-1"] [role="switch"]')
          .click({ timeout: 5000 });
        await gateway.waitForRequest("cron.update", { after: 1, match: { id: "1" } });
        expect(await gateway.getRequests("cron.run")).toHaveLength(1);
      },
    );
  });
});
