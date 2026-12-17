import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "playwright/test";
import { it } from "vitest";
import { takeControlUiScreenshotFrame } from "../test-helpers/control-ui-e2e-screenshot.ts";
import { installNativePluginMockGateway } from "../test-helpers/control-ui-plugin-e2e.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";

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
                    openclawBrowser: {
                      postMessage: async (message: {
                        type: string;
                        url: string;
                        tabId: string;
                      }) => {
                        if (message.type === "open") {
                          await (
                            window as Window & {
                              recordDevicePage: (url: string) => Promise<number>;
                            }
                          ).recordDevicePage(message.url);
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
            methodResponses: {
              "users.github.status": {
                personal: {
                  state: "unavailable",
                  generation: "22222222-2222-4222-8222-222222222222",
                  account: { accountId: 42, login: "saved-octocat" },
                  accessExpiresAtMs: null,
                  refreshState: "failed",
                  pending: null,
                },
              },
            },
          });
          await page.goto(
            new URL(
              "/plugin?plugin=nexus-agent-core&id=nexus-connections",
              suite.server.baseUrl,
            ).toString(),
          );
          await gateway.waitForRequest("users.github.status");

          const surface = page.locator("openclaw-plugin-apps-connections");
          const card = surface
            .locator(".apps-connections__card")
            .filter({ hasText: "@saved-octocat" });
          await expect(card.getByText("Needs attention")).toBeVisible();
          await expect(
            surface.locator(".apps-connections__row").filter({
              has: page.getByText("GitHub", { exact: true }),
            }),
          ).toHaveCount(0);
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
          await expect(dialog.getByText("ABCD-1234")).toBeVisible();
          await expect(
            dialog.getByRole("link", { name: "Open github.com/login/device" }),
          ).toHaveAttribute("href", uri);
          await gateway.waitForRequest("users.github.authorize.poll");
          await expect
            .poll(() =>
              host === "mac"
                ? opened
                : page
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
