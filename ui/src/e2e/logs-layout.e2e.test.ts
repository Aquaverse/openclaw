import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { createControlUiE2eArtifactDir } from "../test-helpers/control-ui-e2e-artifacts.ts";
import { takeControlUiViewportScreenshot } from "../test-helpers/control-ui-e2e-screenshot.ts";
import {
  controlUiBundledSettingsStorageKey,
  installMockGateway,
} from "../test-helpers/control-ui-e2e.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";

const suite = createControlUiE2eSuite({
  name: "Control UI logs native app layout E2E",
  startServerBeforeBrowser: true,
  unavailableMessage: (executablePath) => `Playwright Chromium is unavailable at ${executablePath}`,
});

const artifactRoot = process.env.OPENCLAW_UI_E2E_ARTIFACT_DIR?.trim();
const proofLabel = process.env.OPENCLAW_UI_E2E_PROOF_LABEL?.trim() || "logs-layout";
const viewport = { height: 584, width: 863 };

const logLines = Array.from({ length: 40 }, (_value, index) =>
  JSON.stringify({
    "0": JSON.stringify({ subsystem: "native-layout-e2e" }),
    "1": `log line ${index + 1}`,
    time: new Date(Date.UTC(2026, 6, 21, 12, 0, index)).toISOString(),
    _meta: { logLevelName: "info" },
  }),
);

suite.define(() => {
  it("keeps the toolbar and footer clear of the stream in the macOS dashboard viewport", async () => {
    const proofDir = artifactRoot
      ? path.join(createControlUiE2eArtifactDir("logs-layout", artifactRoot), proofLabel)
      : undefined;
    if (proofDir) {
      await mkdir(path.join(proofDir, "video"), { recursive: true });
    }
    await suite.withPage(
      {
        locale: "en-US",
        serviceWorkers: "block",
        viewport,
        ...(proofDir ? { recordVideo: { dir: path.join(proofDir, "video"), size: viewport } } : {}),
      },
      async ({ page }) => {
        await page.addInitScript((settingsKey) => {
          localStorage.setItem(settingsKey, JSON.stringify({ textScale: 125, themeMode: "dark" }));
          Object.assign(window, {
            __OPENCLAW_NATIVE_WEB_CHROME__: true,
            __OPENCLAW_NATIVE_HISTORY__: { canGoBack: false, canGoForward: false },
          });
          const stamp = () =>
            document.documentElement.classList.add(
              "openclaw-native-macos",
              "openclaw-native-web-chrome",
            );
          if (document.documentElement) {
            stamp();
          } else {
            document.addEventListener("DOMContentLoaded", stamp);
          }
        }, controlUiBundledSettingsStorageKey(suite.server.baseUrl));
        await installMockGateway(page, {
          methodResponses: {
            "logs.tail": {
              cursor: logLines.length,
              file: "/tmp/openclaw/openclaw-2026-07-21.log",
              lines: logLines,
              reset: true,
            },
          },
        });

        await page.goto(`${suite.server.baseUrl}settings/general`);
        await page.locator('.settings-sidebar__item[href="/logs"]').click();
        await expect.poll(() => new URL(page.url()).pathname).toBe("/logs");
        const logRows = page.locator(".log-row");
        await logRows.first().waitFor({ state: "visible" });
        await expect
          .poll(() => logRows.first().getAttribute("aria-setsize"))
          .toBe(String(logLines.length));
        await expect.poll(() => logRows.count()).toBeLessThan(logLines.length);
        if (proofDir) {
          await writeFile(
            path.join(proofDir, "logs-layout.png"),
            await takeControlUiViewportScreenshot(page, page.locator(".logs-card"), [
              page.locator(".log-row").first(),
            ]),
          );
        }

        const metrics = await page.evaluate(() => {
          const box = (selector: string) =>
            document.querySelector(selector)!.getBoundingClientRect();
          const card = document.querySelector<HTMLElement>(".logs-card")!;
          const stream = card.querySelector<HTMLElement>(":scope > .log-stream")!;
          const toolbar = document.querySelector<HTMLElement>(".logs-toolbar")!;
          return {
            cardDisplay: getComputedStyle(card).display,
            streamFlexGrow: getComputedStyle(stream).flexGrow,
            toolbarOverflow: toolbar.scrollWidth - toolbar.clientWidth,
            toolbarOverlap: box(".logs-toolbar").bottom - box(".logs-card").top,
            footerOverlap: box(".logs-card").bottom - box(".logs-footer").top,
          };
        });
        expect(metrics).toMatchObject({ cardDisplay: "flex", streamFlexGrow: "1" });
        expect(metrics.toolbarOverflow).toBeLessThanOrEqual(1);
        expect(metrics.toolbarOverlap).toBeLessThanOrEqual(1);
        expect(metrics.footerOverlap).toBeLessThanOrEqual(1);
        const searchWidth = await page
          .locator(".logs-toolbar__search")
          .evaluate((el) => el.clientWidth);
        const toggle = page.getByRole("switch", { name: "Auto-upload logs" });
        expect(await toggle.count()).toBe(0);
        await page.goto(`${suite.server.baseUrl}settings/general`);
        await page.locator('.settings-sidebar__item[href="/logs"]').waitFor();
        await page.evaluate(() => {
          Object.assign(window, {
            webkit: {
              messageHandlers: {
                openclawDeviceSettings: {
                  postMessage: async ({ type, action }: { type: string; action: string }) =>
                    type === "user-logs"
                      ? {
                          enabled: action === "enable",
                          failed: false,
                          deleted: action === "delete",
                          deletionFailed: false,
                        }
                      : null,
                },
              },
            },
          });
        });
        await page.locator('.settings-sidebar__item[href="/logs"]').click();
        await toggle.waitFor({ state: "attached" });
        expect(await toggle.isChecked()).toBe(false);
        const toolbar = page.locator(".logs-toolbar");
        expect(await toolbar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
          1,
        );
        expect(await page.locator(".logs-toolbar__search").evaluate((el) => el.clientWidth)).toBe(
          searchWidth,
        );
        const placement = await page.locator(".logs-upload-actions").evaluate((el) => {
          const bounds = el.getBoundingClientRect();
          const header = document.querySelector(".page-header-actions")!.getBoundingClientRect();
          const search = document.querySelector(".logs-toolbar")!.getBoundingClientRect();
          return (
            bounds.top >= header.bottom &&
            bounds.bottom <= search.top &&
            Math.abs(el.querySelector("button")!.getBoundingClientRect().right - search.right) < 1
          );
        });
        expect(placement).toBe(true);
        const remove = page.getByRole("button", { name: "Delete uploaded logs" });
        expect(await remove.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
          1,
        );
        if (proofDir) {
          await writeFile(
            path.join(proofDir, "logs-beta.png"),
            await takeControlUiViewportScreenshot(page, page.locator(".logs-card"), [
              logRows.first(),
            ]),
          );
        }
        await page.locator(".logs-toolbar__follow").filter({ has: toggle }).click();
        await expect.poll(() => toggle.isChecked()).toBe(true);
        await page.getByRole("button", { name: "Delete uploaded logs" }).click();
        await page.getByText("Uploaded logs deleted.").waitFor();
        expect(await toggle.isChecked()).toBe(false);
      },
    );
  });

  it("gives the stream the rest of a phone viewport and keeps every control reachable", async () => {
    await suite.withPage(
      { locale: "en-US", serviceWorkers: "block", viewport: { height: 844, width: 390 } },
      async ({ page }) => {
        await installMockGateway(page, {
          methodResponses: {
            "logs.tail": {
              cursor: logLines.length,
              file: "/tmp/openclaw/openclaw-2026-07-21.log",
              lines: logLines,
              reset: true,
            },
          },
        });
        await page.goto(`${suite.server.baseUrl}logs`);
        const logRows = page.locator(".log-row");
        await logRows.first().waitFor({ state: "visible" });

        const layout = await page.evaluate(() => {
          const stream = document.querySelector<HTMLElement>(".log-stream")!;
          const content = document.querySelector<HTMLElement>("main.content")!;
          const search = document.querySelector<HTMLInputElement>(".logs-toolbar input")!;
          const row = stream.querySelector<HTMLElement>(".log-row")!;
          const streamBox = stream.getBoundingClientRect();
          return {
            contentBottom: content.getBoundingClientRect().bottom,
            contentScrolls: content.scrollHeight > content.clientHeight + 1,
            streamBottom: streamBox.bottom,
            streamScrolls: stream.scrollHeight > stream.clientHeight,
            searchAlign: getComputedStyle(search).textAlign,
            subsystem: row.querySelector<HTMLElement>(".log-subsystem")!.getBoundingClientRect()
              .width,
            pageWidth: document.documentElement.scrollWidth,
          };
        });
        expect(layout.contentScrolls).toBe(false);
        expect(layout.streamScrolls).toBe(true);
        expect(layout.contentBottom - layout.streamBottom).toBeLessThanOrEqual(56);
        expect(layout.searchAlign).not.toBe("right");
        expect(layout.subsystem).toBeGreaterThan(0);
        expect(layout.pageWidth).toBeLessThanOrEqual(390);

        // The heading stays for assistive tech at phone width, and stays on screen above the
        // width where the shell header takes over the title.
        const heading = page.getByRole("heading", { name: "Logs", level: 1 });
        await expect.poll(() => heading.count()).toBe(1);
        await page.setViewportSize({ height: 844, width: 641 });
        await heading.waitFor({ state: "visible" });
        await expect
          .poll(async () => (await heading.boundingBox())?.height ?? 0)
          .toBeGreaterThan(1);
        await page.setViewportSize({ height: 844, width: 390 });

        const autoFollow = page.getByRole("switch", { name: "Auto-follow", exact: true });
        await autoFollow.waitFor({ state: "visible" });

        await page.getByRole("button", { name: "Filter", exact: true }).click();
        const info = page.getByRole("menuitemcheckbox", { name: "info", exact: true });
        await info.waitFor({ state: "visible" });
        await expect.poll(() => page.getByRole("menuitemcheckbox").count()).toBe(6);
        await info.click();
        const filter = page.locator('[aria-controls="logs-levels:content"]');
        await expect.poll(() => filter.getAttribute("class")).toContain("active");
        await info.click();
        await expect.poll(() => filter.getAttribute("class")).not.toContain("active");
        await page.keyboard.press("Escape");

        await page.getByRole("button", { name: "More actions", exact: true }).click();
        await page.getByRole("menuitem", { name: "Refresh", exact: true }).waitFor();
        await page.getByRole("menuitem", { name: "Export visible", exact: true }).waitFor();
      },
    );
  });
});
