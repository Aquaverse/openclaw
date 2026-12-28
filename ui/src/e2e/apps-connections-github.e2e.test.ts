import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "playwright/test";
import { it } from "vitest";
import { takeControlUiScreenshotFrame } from "../test-helpers/control-ui-e2e-screenshot.ts";
import { installNativePluginMockGateway } from "../test-helpers/control-ui-plugin-e2e.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";

declare global {
  interface Window {
    recordDevicePage: (url: string) => Promise<number>;
  }
}
const suite = createControlUiE2eSuite({ name: "Apps and connections GitHub" });

suite.define(() => {
  it.each(["web", "mac"])(
    "keeps saved GitHub visible and opens verification once on %s",
    async (host) => {
      await suite.withPage(
        { locale: "en-US", viewport: { width: 1440, height: 1000 } },
        async ({ page }) => {
          const opened: string[] = [];
          if (host === "mac") {
            await page.exposeFunction("recordDevicePage", (url: string) => opened.push(url));
            await page.addInitScript(() => {
              Object.assign(window, {
                webkit: {
                  messageHandlers: {
                    openclawLink: {
                      postMessage: (message: { target: string; url: string }) =>
                        window.recordDevicePage(message.target + ":" + message.url),
                    },
                    openclawBrowser: {
                      postMessage: async (message: {
                        type: string;
                        url: string;
                        tabId: string;
                      }) => {
                        if (message.type === "open") {
                          await window.recordDevicePage(message.url);
                        }
                        return { ok: true, tabId: message.tabId };
                      },
                    },
                  },
                },
              });
            });
          }
          const gateway = await installNativePluginMockGateway(page, {
            nativePlugins: [
              {
                pluginId: "nexus-agent-core",
                rootDir: path.resolve("extensions/nexus-agent-core"),
                source: "./browser/index.ts",
              },
            ],
            operatorScopes: ["operator.admin", "operator.read", "operator.write"],
            presenceUsers: [
              { self: true, id: "11111111-1111-4111-8111-111111111111", name: "Test Person" },
            ],
            deferredMethods: ["users.github.status"],
          });
          const saved = {
            state: "unavailable",
            generation: "22222222-2222-4222-8222-222222222222",
            account: { accountId: 42, login: "saved-octocat" },
            accessExpiresAtMs: null,
            refreshState: "failed",
            pending: null,
          };
          const surface = page.locator("openclaw-plugin-apps-connections");
          const card = surface
            .locator(".apps-connections__card")
            .filter({ hasText: "@saved-octocat" });
          for (let visit = 0; visit < (host === "mac" ? 5 : 1); visit++) {
            await page.goto(
              new URL(
                "/plugin?plugin=nexus-agent-core&id=nexus-rail&view=dashboard",
                suite.server.baseUrl,
              ).toString(),
            );
            await page.goto(
              new URL(
                "/plugin?plugin=nexus-agent-core&id=nexus-connections",
                suite.server.baseUrl,
              ).toString(),
            );
            await gateway.waitForRequest("users.github.status");

            await expect(surface).toBeVisible();
            if (visit === 0 && host === "web") {
              await page.screenshot({ path: path.join(suite.artifactDir, "github-pending.png") });
            }
            await expect(surface.locator(".apps-connections__section").first()).toBeVisible({
              timeout: 2000,
            });
            await expect(surface.locator(".apps-connections__count")).toHaveCount(0);
            await expect(surface.getByRole("status").filter({ hasText: "GitHub" })).toBeVisible();
            if (visit === 0) {
              await gateway.rejectDeferred("users.github.status", { message: "Offline" });
              const status = surface.getByRole("status").filter({ hasText: "GitHub" });
              await expect(status).toContainText("Couldn’t load account status");
              await gateway.deferNext("users.github.status");
              await status.getByRole("button", { name: "Retry" }).click();
              await expect(status).toHaveAttribute("aria-busy", "true");
              await expect(status).not.toContainText("Loading account status");
            }
            await gateway.resolveDeferred("users.github.status", { personal: saved });
            await expect(card.getByText("Needs attention")).toBeVisible();
            await expect(
              surface.locator(".apps-connections__row").filter({
                has: page.getByText("GitHub", { exact: true }),
              }),
            ).toHaveCount(0);
          }
          if (process.env.OPENCLAW_CAPTURE_UI_PROOF === "1") {
            const frame = await takeControlUiScreenshotFrame(page, surface, [card], {
              animations: "disabled",
            });
            await writeFile(
              path.join(suite.artifactDir, "github-connection-needs-attention.png"),
              frame.png,
            );
          }
          await card.getByRole("button", { name: "Manage" }).click();
          const dialog = page.getByRole("dialog", { name: "GitHub" });
          await expect(dialog).toBeVisible();
          const verify = dialog.getByRole("button", { name: "Verify", exact: true });
          for (const outcome of ["ok", "renewal", "error", "network", "login"]) {
            await gateway.deferNext("users.github.status");
            await verify.click();
            await expect(verify).toBeDisabled();
            await expect(
              dialog.getByRole("status").filter({ hasText: "Verifying GitHub" }),
            ).toBeVisible();
            if (outcome === "error") {
              await gateway.rejectDeferred("users.github.status", { message: "Offline" });
            } else {
              await gateway.resolveDeferred("users.github.status", {
                personal:
                  outcome === "ok"
                    ? { ...saved, state: "connected", refreshState: "fresh" }
                    : outcome === "renewal"
                      ? { ...saved, state: "connected", accessExpiresAtMs: Date.now() + 60_000 }
                      : outcome === "network"
                        ? { ...saved, refreshState: "available" }
                        : saved,
              });
            }
            await expect(
              dialog.getByText(
                outcome === "ok"
                  ? "GitHub verification succeeded."
                  : outcome === "renewal"
                    ? "GitHub verification succeeded. GitHub access is still valid. Reconnect before it expires to keep scheduled tasks running."
                    : outcome === "network"
                      ? "Could not verify the connected GitHub account. Check your network or proxy and retry. If access was revoked, reconnect."
                      : outcome === "error"
                        ? "Could not verify GitHub. Try again."
                        : "GitHub could not confirm renewal. Reconnect this account to restore access.",
              ),
            ).toBeVisible();
            await expect(verify).toBeEnabled();
          }
          const uri = "https://github.com/login/device";
          await page
            .context()
            .route(uri, (route) => route.fulfill({ body: "Device verification" }));
          await gateway.deferNext("users.github.authorize.start");
          await dialog.getByRole("button", { name: "Continue with GitHub" }).click();
          await gateway.waitForRequest("users.github.authorize.start");
          await gateway.deferNext("users.github.authorize.poll");
          await gateway.resolveDeferred("users.github.authorize.start", {
            requestId: "33333333-3333-4333-8333-333333333333",
            verificationUri: uri,
            userCode: "ABCD-1234",
            expiresInMs: 60000,
            pollAfterMs: 1000,
          });
          const code = page.getByText("ABCD-1234");
          await expect(code).toBeVisible();
          if (host === "mac") {
            await gateway.waitForRequest("users.github.authorize.poll");
            if (process.env.OPENCLAW_CAPTURE_UI_PROOF === "1") {
              const frame = await takeControlUiScreenshotFrame(page, code, [code], {
                animations: "disabled",
              });
              await writeFile(path.join(suite.artifactDir, "github-device.png"), frame.png);
            }
            await expect(dialog).not.toBeVisible();
            await expect.poll(() => opened.toSorted()).toEqual(["external:" + uri, uri]);
            await page.setViewportSize({ width: 1055, height: 755 });
            const panel = surface.locator(".apps-connections__card").filter({ has: code });
            if (process.env.OPENCLAW_CAPTURE_UI_PROOF === "1") {
              await panel.screenshot({
                path: path.join(suite.artifactDir, "github-split.png"),
                mask: [code],
                animations: "disabled",
              });
            }
            const rows = panel.locator(".settings-row__text");
            await expect(rows.first()).toBeVisible();
            await expect
              .poll(() =>
                rows.evaluateAll((labels) =>
                  labels.every((label) => {
                    const control = label.nextElementSibling;
                    return (
                      control &&
                      control.getBoundingClientRect().top >= label.getBoundingClientRect().bottom &&
                      control.scrollWidth <= control.clientWidth + 1
                    );
                  }),
                ),
              )
              .toBe(true);
            await expect(code).toHaveCSS("white-space", "nowrap");
            await page.getByRole("button", { name: "Copy code" }).click({ trial: true });
            const address = page.getByPlaceholder("Search or enter a URL");
            await address.click();
            await expect(address).toBeFocused();
            return;
          }
          await expect(
            dialog.getByRole("link", { name: "Open github.com/login/device" }),
          ).toHaveAttribute("href", uri);
          await gateway.waitForRequest("users.github.authorize.poll");
          await expect
            .poll(() =>
              page
                .context()
                .pages()
                .map((tab) => tab.url())
                .filter((url) => url === uri),
            )
            .toEqual([uri]);
        },
      );
    },
  );
});
