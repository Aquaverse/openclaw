import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "playwright/test";
import { it } from "vitest";
import { takeControlUiScreenshotFrame } from "../test-helpers/control-ui-e2e-screenshot.ts";
import { defaultControlUiFeatureMethods } from "../test-helpers/control-ui-e2e.ts";
import { installNativePluginMockGateway } from "../test-helpers/control-ui-plugin-e2e.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";

const suite = createControlUiE2eSuite({ name: "Apps and connections Gmail" });
const captureUiProof = process.env.OPENCLAW_CAPTURE_UI_PROOF === "1";

type GmailNativeLinkWindow = Window & {
  openclawNativeLinkMessages?: unknown[];
};

suite.define(() => {
  it("offers recovery for a rejected Drive refresh without disconnecting", async () => {
    await suite.withPage(
      { locale: "zh-CN", viewport: { width: 1280, height: 850 } },
      async ({ page }) => {
        const gateway = await installNativePluginMockGateway(page, {
          nativePlugins: [
            {
              pluginId: "nexus-agent-core",
              rootDir: path.resolve("extensions/nexus-agent-core"),
              source: "./browser/index.ts",
            },
          ],
          operatorScopes: ["operator.admin", "operator.read", "operator.write"],
          featureMethods: [...defaultControlUiFeatureMethods, "googleWorkspace.services.get"],
          methodResponses: {
            "googleWorkspace.services.get": {
              connections: {
                drive: {
                  service: "drive",
                  email: "demo@example.test",
                  googleAuthorized: false,
                  refreshFailed: true,
                  actionPolicies: { updateSharedFiles: "deny" },
                },
              },
            },
          },
        });
        await page.goto(
          suite.server.baseUrl + "plugin?plugin=nexus-agent-core&id=nexus-connections",
        );
        const card = page
          .locator(".apps-connections__card")
          .filter({ hasText: "demo@example.test" });
        await card.getByRole("button", { name: /管理/ }).click();
        const dialog = page.getByRole("dialog", { name: "Google Drive" });
        await expect(dialog.getByText("demo@example.test")).toBeVisible();
        if (captureUiProof) {
          await page.screenshot({
            animations: "disabled",
            path: path.join(suite.artifactDir, "drive-recovery.png"),
          });
        }
        await expect(card).toContainText("授权刷新失败");
        await expect(dialog.getByRole("button", { name: "补充授权" })).toBeEnabled();
        expect(await gateway.getRequests("googleWorkspace.services.disconnect")).toHaveLength(0);
      },
    );
  });

  it("shows multiple Gmail accounts and their access in the management dialog", async () => {
    await suite.withPage(
      { locale: "en-US", viewport: { width: 1440, height: 1000 }, colorScheme: "light" },
      async ({ page }) => {
        await installNativePluginMockGateway(page, {
          nativePlugins: [
            {
              pluginId: "nexus-agent-core",
              rootDir: path.resolve("extensions/nexus-agent-core"),
              source: "./browser/index.ts",
            },
          ],
          operatorScopes: ["operator.admin", "operator.read", "operator.write"],
          featureMethods: [
            ...defaultControlUiFeatureMethods,
            "googleWorkspace.gmail.accounts.list",
            "googleWorkspace.gmail.authorize.begin",
            "googleWorkspace.gmail.authorize.status",
            "googleWorkspace.gmail.accounts.disconnect",
            "googleWorkspace.gmail.accounts.disconnectAll",
            "googleWorkspace.gmail.policy.update",
          ],
          methodResponses: {
            "googleWorkspace.gmail.accounts.list": {
              accounts: [
                {
                  accountId: "first",
                  email: "first@example.test",
                  connectedAt: 1,
                  updatedAt: 1,
                  permissions: { read: true, send: true, manage: false, import: false },
                  actionPolicies: {
                    accessDrafts: "allow",
                    accessLabels: "allow",
                    search: "allow",
                    read: "allow",
                    draft: "allow",
                    manageLabels: "allow",
                    markRead: "allow",
                    import: "allow",
                    send: "ask",
                    trash: "allow",
                  },
                },
                {
                  accountId: "second",
                  email: "second@example.test",
                  connectedAt: 2,
                  updatedAt: 2,
                  permissions: { read: true, send: false, manage: false, import: false },
                  actionPolicies: {
                    accessDrafts: "allow",
                    accessLabels: "allow",
                    search: "allow",
                    read: "allow",
                    draft: "allow",
                    manageLabels: "allow",
                    markRead: "allow",
                    import: "allow",
                    send: "ask",
                    trash: "allow",
                  },
                },
              ],
            },
          },
        });
        await page.goto(
          new URL(
            "/plugin?plugin=nexus-agent-core&id=nexus-connections",
            suite.server.baseUrl,
          ).toString(),
        );

        const surface = page.locator("openclaw-plugin-apps-connections");
        await expect(surface.getByRole("heading", { name: "Apps & connections" })).toBeVisible();
        const gmailRow = surface.locator(".apps-connections__row").filter({
          has: page.locator(".apps-connections__row-title", { hasText: "Gmail" }),
        });
        await expect(gmailRow.getByRole("button", { name: "Add" })).toBeVisible();
        if (captureUiProof) {
          const before = await takeControlUiScreenshotFrame(page, surface, [gmailRow], {
            animations: "disabled",
            fullPage: true,
          });
          await writeFile(path.join(suite.artifactDir, "gmail-connections-before.png"), before.png);
        }

        await gmailRow.getByRole("button", { name: "Add" }).click();
        const dialog = page.getByRole("dialog", { name: "Gmail" });
        await expect(dialog.getByText("first@example.test", { exact: true })).toBeVisible();
        await expect(dialog.getByText("second@example.test", { exact: true })).toBeVisible();
        await expect(dialog.getByRole("heading", { name: "Read permissions" })).toBeVisible();
        await expect(
          dialog.getByRole("heading", { name: "Write and delete permissions" }),
        ).toBeVisible();
        await expect(dialog.getByText("Access drafts", { exact: true })).toBeVisible();
        await expect(
          dialog.getByText("Apply or remove existing labels (creation unavailable)", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(dialog.getByText("Mark as read or unread", { exact: true })).toBeVisible();
        await expect(dialog.getByText("Import emails", { exact: true })).toBeVisible();
        await expect(
          dialog.getByText("Move emails to or from trash", { exact: true }),
        ).toBeVisible();
        await expect(
          dialog.locator('[data-gmail-permission="read"]').getByText("Google authorized"),
        ).toBeVisible();
        await dialog.getByRole("button", { name: "second@example.test" }).click();
        await expect(
          dialog
            .locator('[data-gmail-permission="send"]')
            .getByText("Needs additional Google access"),
        ).toBeVisible();
        if (captureUiProof) {
          const after = await takeControlUiScreenshotFrame(page, dialog, [dialog], {
            animations: "disabled",
          });
          await writeFile(path.join(suite.artifactDir, "gmail-connections-after.png"), after.png);
        }
      },
    );
  });

  it("opens Gmail authorization through the macOS native external-link bridge", async () => {
    await suite.withPage(
      { locale: "en-US", viewport: { width: 1440, height: 1000 }, colorScheme: "light" },
      async ({ page }) => {
        await page.addInitScript(() => {
          const messages: unknown[] = [];
          Object.assign(window, {
            openclawNativeLinkMessages: messages,
            webkit: {
              messageHandlers: {
                openclawLink: { postMessage: (message: unknown) => messages.push(message) },
              },
            },
          });
        });
        const gateway = await installNativePluginMockGateway(page, {
          nativePlugins: [
            {
              pluginId: "nexus-agent-core",
              rootDir: path.resolve("extensions/nexus-agent-core"),
              source: "./browser/index.ts",
            },
          ],
          operatorScopes: ["operator.admin", "operator.read", "operator.write"],
          featureMethods: [
            ...defaultControlUiFeatureMethods,
            "googleWorkspace.gmail.accounts.list",
            "googleWorkspace.gmail.authorize.begin",
            "googleWorkspace.gmail.authorize.status",
            "googleWorkspace.gmail.authorize.cancel",
          ],
          methodResponses: {
            "googleWorkspace.gmail.accounts.list": { accounts: [] },
            "googleWorkspace.gmail.authorize.begin": {
              flowId: "gmail-flow",
              authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture",
              expiresAt: Date.now() + 60_000,
            },
            "googleWorkspace.gmail.authorize.status": {
              flowId: "gmail-flow",
              state: "pending",
            },
          },
        });
        await page.goto(
          new URL(
            "/plugin?plugin=nexus-agent-core&id=nexus-connections",
            suite.server.baseUrl,
          ).toString(),
        );

        const surface = page.locator("openclaw-plugin-apps-connections");
        const gmailRow = surface.locator(".apps-connections__row").filter({
          has: page.locator(".apps-connections__row-title", { hasText: "Gmail" }),
        });
        await gmailRow.getByRole("button", { name: "Add" }).click();
        const dialog = page.getByRole("dialog", { name: "Gmail" });
        await dialog.getByRole("button", { name: "Add Gmail account" }).click();

        await expect
          .poll(() =>
            page.evaluate(() => (window as GmailNativeLinkWindow).openclawNativeLinkMessages ?? []),
          )
          .toContainEqual({
            type: "open-link",
            url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture",
            target: "external",
          });

        await dialog.getByRole("button", { name: "Close" }).click();
        await expect(dialog).toHaveCount(0);
        await gmailRow.getByRole("button", { name: "Add" }).click();
        const reopenedDialog = page.getByRole("dialog", { name: "Gmail" });
        await expect(
          reopenedDialog.getByRole("button", { name: "Add Gmail account" }),
        ).toBeEnabled();
        const cancellation = await gateway.waitForRequest(
          "googleWorkspace.gmail.authorize.cancel",
          { after: 0, match: { flowId: "gmail-flow" } },
        );
        expect(cancellation.params).toEqual({ flowId: "gmail-flow" });
      },
    );
  });

  it("shows single-account Drive, Sheets, and Docs connections with per-action access", async () => {
    await suite.withPage(
      { locale: "en-US", viewport: { width: 1440, height: 1000 }, colorScheme: "light" },
      async ({ page }) => {
        await installNativePluginMockGateway(page, {
          nativePlugins: [
            {
              pluginId: "nexus-agent-core",
              rootDir: path.resolve("extensions/nexus-agent-core"),
              source: "./browser/index.ts",
            },
          ],
          operatorScopes: ["operator.admin", "operator.read", "operator.write"],
          featureMethods: [
            ...defaultControlUiFeatureMethods,
            "googleWorkspace.services.get",
            "googleWorkspace.services.policy.update",
            "googleWorkspace.services.disconnect",
          ],
          methodResponses: {
            "googleWorkspace.services.get": {
              connections: {
                drive: {
                  service: "drive",
                  email: "owner@example.test",
                  connectedAt: 1,
                  updatedAt: 1,
                  googleAuthorized: true,
                  actionPolicies: {
                    accessFiles: "allow",
                    viewSharing: "allow",
                    createPrivateFiles: "allow",
                    createSharedFiles: "ask",
                    updatePrivateFiles: "allow",
                    updateSharedFiles: "ask",
                    trashFiles: "allow",
                    manageSharing: "ask",
                    deleteFiles: "allow",
                  },
                },
                sheets: {
                  service: "sheets",
                  email: "sheets-owner@example.test",
                  connectedAt: 1,
                  updatedAt: 1,
                  googleAuthorized: true,
                  actionPolicies: {
                    accessSpreadsheets: "allow",
                    createSpreadsheets: "allow",
                    updatePrivateSpreadsheetValues: "allow",
                    updateSharedSpreadsheetValues: "ask",
                    editPrivateSpreadsheets: "allow",
                    editSharedSpreadsheets: "ask",
                    clearSpreadsheetValues: "allow",
                  },
                },
                docs: {
                  service: "docs",
                  email: "docs-owner@example.test",
                  connectedAt: 1,
                  updatedAt: 1,
                  googleAuthorized: true,
                  actionPolicies: {
                    accessDocuments: "allow",
                    createDocuments: "allow",
                    editPrivateDocuments: "allow",
                    editSharedDocuments: "ask",
                  },
                },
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

        const surface = page.locator("openclaw-plugin-apps-connections");
        await expect(surface.getByText("owner@example.test", { exact: true })).toBeVisible();
        const cards = surface.locator(".apps-connections__card");
        for (const service of ["Google Drive", "Google Sheets", "Google Docs"]) {
          await expect(cards.getByText(service, { exact: true })).toBeVisible();
          await expect(
            surface.locator(".apps-connections__row").getByText(service, { exact: true }),
          ).toHaveCount(0);
        }
        if (captureUiProof) {
          const catalogFrame = await takeControlUiScreenshotFrame(page, surface, [cards.first()], {
            animations: "disabled",
            fullPage: true,
          });
          await writeFile(
            path.join(suite.artifactDir, "google-workspace-connections-catalog.png"),
            catalogFrame.png,
          );
        }

        const driveCard = surface.locator(".apps-connections__card").filter({
          has: page.getByText("owner@example.test", { exact: true }),
        });
        await driveCard.getByRole("button", { name: "Manage" }).click();
        const dialog = page.getByRole("dialog", { name: "Google Drive" });
        await expect(dialog.getByRole("heading", { name: "Read permissions" })).toBeVisible();
        await expect(
          dialog.getByRole("heading", { name: "Write and delete permissions" }),
        ).toBeVisible();
        await expect(dialog.getByText("Google authorized", { exact: true }).first()).toBeVisible();
        await expect(
          dialog.getByText("Create or upload private files", { exact: true }),
        ).toBeVisible();
        await expect(dialog.getByText("Update shared files", { exact: true })).toBeVisible();
        await expect(dialog.getByText("Delete files permanently", { exact: true })).toBeVisible();
        if (captureUiProof) {
          const dialogFrame = await takeControlUiScreenshotFrame(page, dialog, [dialog], {
            animations: "disabled",
          });
          await writeFile(
            path.join(suite.artifactDir, "google-workspace-drive-management.png"),
            dialogFrame.png,
          );
        }

        await dialog.getByRole("button", { name: "Close" }).click();
        const sheetsCard = surface.locator(".apps-connections__card").filter({
          hasText: "sheets-owner@example.test",
        });
        await sheetsCard.getByRole("button", { name: "Manage" }).click();
        const sheetsDialog = page.getByRole("dialog", { name: "Google Sheets" });
        await expect(
          sheetsDialog.getByText("Update private spreadsheet values", { exact: true }),
        ).toBeVisible();
        await expect(
          sheetsDialog.getByText("Edit shared spreadsheets", { exact: true }),
        ).toBeVisible();
        await expect(sheetsDialog.getByText("Clear cell values", { exact: true })).toBeVisible();
        if (captureUiProof) {
          const sheetsFrame = await takeControlUiScreenshotFrame(
            page,
            sheetsDialog,
            [sheetsDialog],
            { animations: "disabled" },
          );
          await writeFile(
            path.join(suite.artifactDir, "google-workspace-sheets-management.png"),
            sheetsFrame.png,
          );
        }

        await sheetsDialog.getByRole("button", { name: "Close" }).click();
        const docsCard = surface.locator(".apps-connections__card").filter({
          hasText: "docs-owner@example.test",
        });
        await docsCard.getByRole("button", { name: "Manage" }).click();
        const docsDialog = page.getByRole("dialog", { name: "Google Docs" });
        await expect(docsDialog.getByText("Edit private documents", { exact: true })).toBeVisible();
        await expect(docsDialog.getByText("Edit shared documents", { exact: true })).toBeVisible();
        if (captureUiProof) {
          const docsFrame = await takeControlUiScreenshotFrame(page, docsDialog, [docsDialog], {
            animations: "disabled",
          });
          await writeFile(
            path.join(suite.artifactDir, "google-workspace-docs-management.png"),
            docsFrame.png,
          );
        }
      },
    );
  });
});
