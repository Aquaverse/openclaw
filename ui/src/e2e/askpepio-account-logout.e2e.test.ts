import path from "node:path";
import { expect, it } from "vitest";
import { waitForControlUiGatewayReady } from "../test-helpers/control-ui-e2e-readiness.ts";
import { installMockGateway } from "../test-helpers/control-ui-e2e.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";

const suite = createControlUiE2eSuite({ name: "AskPepio account logout" });

suite.define(() => {
  for (const native of [false, true]) {
    it(
      native
        ? "asks the Mac host to sign out"
        : "opens the development logout confirmation from the avatar menu",
      async () =>
        suite.withPage({ viewport: { width: 1000, height: 720 } }, async ({ page }) => {
          let offered = native;
          let reads = 0;
          if (native) {
            await page.addInitScript(() => {
              Object.assign(window, {
                webkit: {
                  messageHandlers: {
                    askPepioSignOut: {
                      postMessage: () => (document.body.dataset.nativeLogout = "requested"),
                    },
                  },
                },
              });
            });
          }
          await page.route(/\/__askpepio\/logout(?:\?|$)/, (route) => {
            if (route.request().method() === "HEAD") {
              reads++;
            }
            return route.request().method() === "HEAD"
              ? route.fulfill({
                  status: offered ? 204 : 404,
                  headers: offered
                    ? { "X-AskPepio-Logout": "available", "X-AskPepio-Email": "user%40example.org" }
                    : {},
                })
              : route.fulfill({ contentType: "text/html", body: "<h1>退出 AskPepio</h1>" });
          });
          await installMockGateway(page, {
            sessions: [],
            historyMessages: [],
            methodResponses: {
              "agents.list": {
                defaultId: "main",
                mainKey: "main",
                agents: [{ id: "main" }, { id: "research" }],
              },
            },
          });
          await page.goto(suite.server.baseUrl + "new");
          await waitForControlUiGatewayReady(page);
          await expect.poll(() => reads).toBe(1);
          const sidebar = page.locator("openclaw-app-sidebar");
          expect(await sidebar.locator('[aria-controls="sidebar-pages-menu"]').count()).toBe(0);
          await sidebar.locator(".sidebar-agent-card__main").click({ button: "right" });
          const picker = sidebar.locator(".sidebar-agent-menu");
          await picker.locator('[data-value="agent:main"]').waitFor();
          expect(
            await picker
              .locator('[data-value="agent:research"], [data-value="command:new-agent"]')
              .count(),
          ).toBe(0);
          await page.keyboard.press("Escape");
          const trigger = page.locator(".sidebar-identity-card");
          await trigger.click();
          const menu = page.locator(".sidebar-identity-menu");
          const action = menu.locator('[data-value="command:askpepio-logout"]');
          if (!native) {
            await menu.waitFor();
            expect(await action.count()).toBe(0);
            await menu.screenshot({
              animations: "disabled",
              path: path.join(suite.artifactDir, "before.png"),
            });
            await page.keyboard.press("Escape");
            offered = true;
            await trigger.click();
          }
          await action.waitFor();
          await expect.poll(() => action.textContent()).toContain("user@example.org");
          expect(
            await menu
              .locator("[data-value]")
              .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-value"))),
          ).toEqual(["command:profile", "command:settings", "command:askpepio-logout"]);
          await expect.poll(() => menu.getAttribute("data-phase")).toBe("open");
          await menu.screenshot({
            animations: "disabled",
            path: path.join(suite.artifactDir, native ? "mac-menu.png" : "dev-menu.png"),
          });
          const beforeReopen = reads;
          await page.keyboard.press("Escape");
          await menu.waitFor({ state: "hidden" });
          await trigger.click();
          await expect.poll(() => menu.getAttribute("data-phase")).toBe("open");
          expect(await action.textContent()).toContain("user@example.org");
          expect(reads).toBe(beforeReopen);
          await action.click();
          if (native) {
            await expect
              .poll(() => page.locator("body").getAttribute("data-native-logout"))
              .toBe("requested");
          } else {
            await page.waitForURL(
              (url) => url.pathname === "/__askpepio/logout" && url.searchParams.has("lang"),
            );
          }
        }),
    );
  }
});
