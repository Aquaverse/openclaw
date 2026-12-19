import { expect, it } from "vitest";
import {
  defaultControlUiFeatureMethods,
  installMockGateway,
} from "../test-helpers/control-ui-e2e.ts";
import {
  configSchema,
  configSnapshot,
  objectSchema,
} from "./config-composer-fixtures.test-support.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";
import { expectedWindowBrand } from "./document-title.test-support.ts";

const suite = createControlUiE2eSuite({ name: "Ask Pepio settings branding" });
suite.define(() => {
  it.runIf(expectedWindowBrand === "Ask Pepio")(
    "brands the email secret and its updater without changing the key",
    () =>
      suite.withPage({ viewport: { width: 1152, height: 900 } }, async ({ page }) => {
        const name = "OPENCLAW_EMAIL_0123456789ABCDEF0123456789ABCDEF";
        await installMockGateway(page, {
          featureMethods: ["secrets.store.list", "secrets.store.set", "secrets.store.delete"],
          methodResponses: {
            "secrets.store.list": {
              entries: [
                {
                  name,
                  kind: "secret",
                  scopeKind: "team",
                  scopeId: "",
                  updatedBy: "openclaw-macos",
                  createdAtMs: 1,
                  updatedAtMs: Date.now(),
                },
              ],
            },
          },
        });
        await page.goto(suite.server.baseUrl + "settings/secrets");
        const row = page.locator(".secrets-store__row").first();
        await row.waitFor();
        if (process.env.OPENCLAW_CAPTURE_UI_PROOF === "1") {
          await row.screenshot({ path: suite.artifactDir + "/brand-secret.png" });
        }
        expect(await row.textContent()).not.toMatch(/openclaw/i);
        expect(await row.textContent()).toContain("AskPepio");
      }),
  );

  it.runIf(expectedWindowBrand === "Ask Pepio")(
    "brands a paired client, channel, approval and audit hint",
    () =>
      suite.withPage({ viewport: { width: 1200, height: 960 } }, async ({ page }) => {
        await installMockGateway(page, {
          featureMethods: [
            ...defaultControlUiFeatureMethods,
            "channels.status",
            "config.get",
            "plugins.list",
            "approval.history",
          ],
          methodResponses: {
            "logs.tail": {
              file: "/synthetic/askpepio-2026-12-14.log",
              cursor: 2,
              reset: true,
              lines: [
                JSON.stringify({
                  "0": '{"subsystem":"openclaw.chat"}',
                  message: "Synthetic ready",
                  _meta: { logLevelName: "INFO" },
                }),
              ],
            },
            "config.get": configSnapshot(
              { meta: { agentRuntime: { id: "auto" } } },
              "brand-settings",
            ),
            "config.schema": configSchema(
              objectSchema("", {
                meta: objectSchema("Meta", {
                  buzz: {
                    type: "string",
                    description: "Connect OpenClaw agents to Buzz team rooms.",
                  },
                  qa: {
                    type: "string",
                    description:
                      "Synthetic Slack-class transport for automated OpenClaw QA scenarios.",
                  },
                  synology: {
                    type: "string",
                    description:
                      "Connect your Synology NAS Chat to OpenClaw with full agent capabilities.",
                  },
                  agentRuntime: objectSchema("Agent runtime", {
                    id: {
                      type: "string",
                      description:
                        'Provider agent runtime id: "openclaw", "auto", or a registered plugin.',
                    },
                  }),
                }),
              }),
            ),
            "device.pair.list": {
              pending: [],
              paired: [
                {
                  deviceId: "example-client",
                  clientId: "openclaw-control-ui",
                  roles: ["operator"],
                  platform: "macOS",
                },
              ],
            },
            "node.list": { nodes: [] },
            "system-presence": [],
            "environments.list": { environments: [] },
            "plugins.list": {
              plugins: [
                {
                  id: "feishu",
                  name: "Feishu/Lark",
                  description: "OpenClaw Feishu/Lark channel plugin",
                },
              ],
              diagnostics: [],
              mutationAllowed: true,
            },
            "channels.status": {
              ts: 1,
              channelOrder: ["feishu"],
              channelLabels: { feishu: "Feishu/Lark" },
              channelMeta: [{ id: "feishu", label: "Feishu/Lark" }],
              channels: {},
              channelAccounts: {},
              channelDefaultAccountId: {},
            },
            "approval.history": {
              items: [
                {
                  id: "approval-test",
                  urlPath: "/approve/approval-test",
                  status: "denied",
                  presentation: {
                    kind: "system-agent",
                    title: "OpenClaw change",
                    proposalHash: "a".repeat(64),
                    description: "Synthetic change",
                    allowedDecisions: ["allow-once", "deny"],
                  },
                  createdAtMs: 1,
                  expiresAtMs: 1000,
                  resolvedAtMs: 2,
                  decision: "deny",
                  reason: "user",
                  source: { agentId: "main" },
                  resolver: { kind: "device", id: "synthetic-device" },
                },
              ],
            },
          },
        });
        for (const [route, expected] of [
          ["settings/profile", "AskPepio"],
          ["logs", "askpepio-2026-12-14.log"],
          ["settings/devices", "AskPepio · Web"],
          ["settings/approvals", "AskPepio change"],
          ["debug", "security audit --deep"],
          ["settings/channels", "AskPepio Feishu/Lark channel plugin"],
        ] as const) {
          await page.goto(suite.server.baseUrl + route);
          await page.getByText(expected, { exact: false }).first().waitFor({ timeout: 10000 });
          if (route === "settings/profile") {
            expect(await page.locator(".profile-hero__badge").textContent()).toMatch(/ask ?pepio/i);
          }
          if (route === "logs") {
            await page
              .getByText("askpepio.chat", { exact: true })
              .first()
              .waitFor({ timeout: 6000 });
          }
          expect(await page.title()).not.toContain("OpenClaw");
          expect(await page.locator("openclaw-app").textContent()).not.toMatch(
            /openclaw-control-ui|OpenClaw change|openclaw security audit|OpenClaw Feishu/,
          );
        }
        await page.goto(suite.server.baseUrl + "settings/advanced?section=meta");
        for (const label of [
          "Connect AskPepio agents to Buzz",
          "automated AskPepio QA",
          "NAS Chat to AskPepio",
        ]) {
          await page.getByText(label, { exact: false }).first().waitFor({ timeout: 6500 });
        }
        await page.getByText("Agent runtime", { exact: true }).first().click();
        await page
          .locator("button.settings-section__help-button[aria-label*='ID']")
          .last()
          .click({ timeout: 5000 });
        await page
          .getByText('Provider agent runtime id: "auto"', { exact: false })
          .first()
          .waitFor({ timeout: 5000 });
      }),
  );
});
