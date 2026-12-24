import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { PRIVACY_BLOCK_NOTICE } from "../../../src/shared/privacy-block.ts";
import { takeControlUiScreenshotFrame } from "../test-helpers/control-ui-e2e-screenshot.ts";
import { installMockGateway } from "../test-helpers/control-ui-e2e.ts";
import { modelSessionList } from "./chat-runtime-fixtures.test-support.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";

const suite = createControlUiE2eSuite({ name: "Control UI enterprise privacy controls" });

suite.define(() => {
  it("keeps policy and model discovery reachable with an empty workspace catalog", async () => {
    await suite.withPage({ viewport: { width: 1280, height: 900 } }, async ({ page }) => {
      const gateway = await installMockGateway(page, { agentModel: "vllm/old", models: [] });
      await page.addInitScript(() => {
        localStorage.setItem("openclaw.i18n.locale", "en");
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.dataset.askpepioAccount = "true";
        });
      });
      await page.route("**/__askpepio/privacy?agent_id=main", (route) =>
        route.fulfill({ status: 503 }),
      );
      let refreshed = false;
      await page.route("**/__askpepio/models/refresh", (route) => {
        refreshed = true;
        return route.fulfill({ status: 204, headers: { "X-AskPepio-Models-Changed": "false" } });
      });
      await page.goto(suite.server.baseUrl + "chat");
      const composer = page.locator(".agent-chat__input");
      const privacy = composer.locator(".chat-controls__privacy");
      await expect.poll(() => privacy.textContent()).toBe("Policy unavailable");
      const trigger = composer.locator("[data-chat-model-select]");
      await expect.poll(() => trigger.getAttribute("data-chat-model-empty")).toBe("true");
      const before = (await gateway.getRequests("models.list")).length;
      await trigger.click();
      await expect.poll(() => refreshed).toBe(true);
      await expect
        .poll(async () => (await gateway.getRequests("models.list")).length)
        .toBeGreaterThan(before);
    });
  });

  it("starts a new managed conversation with both optional switches off after a policy retry", async () => {
    await suite.withPage({ viewport: { width: 1280, height: 900 } }, async ({ page }) => {
      const gateway = await installMockGateway(page, {
        agentModel: "vllm/private",
        models: [
          { id: "private", provider: "vllm", name: "Private model", supportsPiiReplace: true },
        ],
        featureMethods: ["sessions.create"],
      });
      await page.addInitScript(() => {
        localStorage.setItem("openclaw.i18n.locale", "en");
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.dataset.askpepioAccount = "true";
        });
      });
      let available = false;
      await page.route("**/__askpepio/privacy?agent_id=main", (route) =>
        available
          ? route.fulfill({
              json: {
                scope: "user",
                policy_version: 5,
                preferences: { body_opt_in: true, attachment_opt_in: true },
                effective: { body: true, attachment: true },
                rules: {
                  EMAIL: "replace",
                  PHONE: "replace",
                  PERSON: "replace",
                  ID: "mask",
                  CARD: "mask",
                  ADDRESS: "replace",
                  IP: "off",
                  ACCOUNT: "off",
                  SECRET: "off",
                  PUBLIC_KEY: "off",
                  PRIVATE_KEY: "off",
                  TERM: "off",
                  ORGANIZATION: "replace",
                  DATE_OF_BIRTH: "mask",
                },
                has_mandatory_keywords: false,
                has_block_rules: false,
              },
            })
          : route.fulfill({ status: 503 }),
      );
      await page.route("**/__askpepio/privacy/ruleset?agent_id=main", (route) =>
        route.fulfill({ status: 204 }),
      );
      await page.goto(suite.server.baseUrl + "new");
      const trigger = page.locator(".new-session-page__composer .chat-controls__privacy");
      await expect.poll(() => trigger.textContent()).toBe("Policy unavailable");
      await trigger.click();
      const panel = page.getByRole("dialog", { name: "Sensitive info redaction" });
      await panel.getByRole("button", { name: "Retry" }).waitFor();
      available = true;
      await panel.getByRole("button", { name: "Retry" }).click();
      await expect.poll(() => trigger.textContent()).toBe("Redaction off");
      for (const name of ["Redact message", "Redact attachments"]) {
        expect(await panel.getByRole("switch", { name }).isChecked()).toBe(false);
      }
      await trigger.click();
      await page.locator(".new-session-page__message").fill("example");
      await gateway.deferNext("sessions.create");
      await page.getByRole("button", { name: "Start session", exact: true }).click();
      expect((await gateway.waitForRequest("sessions.create")).params).toMatchObject({
        piiReplace: false,
      });
    });
  });

  it("applies the current enterprise privacy policy in a running chat", async () => {
    await suite.withPage({ viewport: { width: 1280, height: 900 } }, async ({ page }) => {
      const sessionKey = "agent:main:main";
      const summary = `Your request couldn't be completed: ${PRIVACY_BLOCK_NOTICE}`;
      const legacy =
        "Couldn't sign in to the AI service. Sign in again under Models in the OpenClaw app or run `openclaw configure`.";
      const model = {
        id: "private",
        provider: "vllm",
        name: "Private model",
        supportsPiiReplace: true,
      };
      const gateway = await installMockGateway(page, {
        agentModel: "vllm/private",
        models: [model],
        historyMessages: [
          { role: "user", content: "Example", timestamp: 1 },
          {
            role: "custom",
            content: legacy,
            timestamp: 2,
            customType: "run-failed-before-reply",
            openclawRunError: {
              runId: "legacy",
              summary: legacy,
              cause: { provider: "vllm", failoverReason: "auth" },
            },
          },
          { role: "user", content: "Next example", timestamp: 3 },
          {
            role: "custom",
            content: summary,
            timestamp: 4,
            customType: "run-failed-before-reply",
            openclawRunError: { runId: "blocked", summary },
          },
        ],
        methodResponses: {
          "sessions.list": modelSessionList(
            {
              key: sessionKey,
              kind: "direct",
              model: model.id,
              modelProvider: model.provider,
              updatedAt: 1,
            },
            { model: model.id, modelProvider: model.provider },
          ),
        },
      });
      await page.addInitScript(() => {
        localStorage.setItem("openclaw.i18n.locale", "zh-CN");
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.dataset.askpepioAccount = "true";
        });
      });
      let scope = "attachments";
      let version = 4;
      let hasBlockRules = true;
      let hasMandatoryKeywords = true;
      await page.route("**/__askpepio/privacy?agent_id=main", (route) =>
        scope === "unavailable"
          ? route.fulfill({ status: 503 })
          : route.fulfill({
              json: {
                scope,
                policy_version: version,
                preferences: { body_opt_in: false, attachment_opt_in: false },
                effective: { body: scope === "all", attachment: scope !== "user" },
                rules: {
                  EMAIL: "replace",
                  PHONE: "replace",
                  PERSON: "replace",
                  ID: "mask",
                  CARD: "mask",
                  ADDRESS: "replace",
                  IP: "off",
                  ACCOUNT: hasBlockRules ? "block" : "off",
                  SECRET: hasBlockRules ? "block" : "off",
                  PUBLIC_KEY: hasBlockRules ? "block" : "off",
                  PRIVATE_KEY: hasBlockRules ? "block" : "off",
                  TERM: "replace",
                },
                additional_rules:
                  scope === "all" ? { ORGANIZATION: "replace", DATE_OF_BIRTH: "mask" } : undefined,
                has_block_rules: hasBlockRules,
                has_mandatory_keywords: hasMandatoryKeywords,
              },
            }),
      );
      await page.goto(`${suite.server.baseUrl}chat`);
      const trigger = page.locator(".agent-chat__input .chat-controls__privacy");
      const denial = page
        .locator(".chat-run-failure")
        .filter({ hasText: "模型服务拒绝了本次请求" });
      await denial.locator(".chat-run-failure__toggle").click();
      const details = page.locator(".chat-run-failure__log").filter({ hasText: "模型访问权限" });
      await details.waitFor();
      expect(await details.textContent()).not.toMatch(/openclaw/i);
      expect(await denial.getByText("打开模型").count()).toBe(0);
      await page.screenshot({ path: `${suite.artifactDir}/permission-denial.png` });
      await page.keyboard.press("Escape");
      const failure = page
        .locator(".chat-run-failure")
        .filter({ hasText: "企业策略已阻止本次请求" });
      await failure.locator(".chat-run-failure__title").waitFor();
      expect(await failure.locator(".chat-run-failure__retry").count()).toBe(0);
      const panel = page.getByRole("dialog", { name: "敏感信息脱敏" });
      const capture = async (stage = scope) => {
        const frame = await takeControlUiScreenshotFrame(
          page,
          page.locator("body"),
          [trigger, panel],
          {
            elements: [trigger, panel],
            animations: "disabled",
          },
        );
        const name = `${suite.artifactDir}/privacy-${stage}`;
        await writeFile(`${name}.png`, frame.png);
        await writeFile(`${name}-button.png`, frame.elements[0]!.png);
        await writeFile(`${name}-panel.png`, frame.elements[1]!.png);
      };
      const expectStatus = async (text: string) => {
        await expect.poll(() => trigger.textContent()).toBe(text);
        expect(await trigger.getAttribute("aria-label")).toContain(text);
      };
      await expectStatus("仅附件脱敏");
      await trigger.click();
      const toggle = panel.getByRole("switch");
      const body = panel.getByRole("switch", { name: "正文脱敏" });
      const attachment = panel.getByRole("switch", { name: "附件脱敏" });
      await panel.getByText("企业强制", { exact: true }).waitFor();
      expect(await attachment.count()).toBe(0);
      await capture();
      await body.click();
      expect((await gateway.waitForRequest("sessions.patch")).params).toMatchObject({
        key: sessionKey,
        piiReplace: "body",
      });
      await expectStatus("正文和附件脱敏");
      const reopen = async (next: string) => {
        await trigger.click();
        await panel.waitFor({ state: "hidden" });
        scope = next;
        version++;
        await trigger.click();
        if (scope !== "unavailable") {
          await panel.getByText(`企业策略 v${version}`).waitFor();
        }
      };
      await reopen("all");
      await expectStatus("企业强制脱敏");
      expect(await toggle.count()).toBe(0);
      expect(await panel.getByText("企业强制", { exact: true }).count()).toBe(2);
      await panel.getByText("企业处理规则").click();
      await panel.getByText("内网 IP").waitFor();
      await capture();
      await reopen("user");
      await expectStatus("仅正文脱敏");
      expect(await body.isChecked()).toBe(true);
      expect(await attachment.isChecked()).toBe(false);
      await panel.getByText("企业处理规则").click();
      await capture("user-body");
      await attachment.click();
      await expectStatus("正文和附件脱敏");
      expect(await body.isChecked()).toBe(true);
      expect(await attachment.isChecked()).toBe(true);
      await capture();
      await body.click();
      await expectStatus("仅附件脱敏");
      expect(await attachment.isChecked()).toBe(true);
      await capture("user-attachments");
      await attachment.click();
      await expectStatus("仅强制规则");
      expect(await body.isChecked()).toBe(false);
      expect(await attachment.isChecked()).toBe(false);
      await expect
        .poll(async () => (await gateway.getRequests("sessions.patch")).map(({ params }) => params))
        .toMatchObject(
          ["body", true, "attachments", false].map((piiReplace) => ({
            key: sessionKey,
            piiReplace,
          })),
        );
      await panel.getByText("始终生效的企业规则").waitFor();
      await capture("user-off");
      await trigger.click();
      await panel.waitFor({ state: "hidden" });
      await page.route("**/__askpepio/privacy/ruleset?agent_id=main", (route) =>
        route.fulfill({
          json: {
            schema_version: 1,
            policy_version: version,
            categories: ["ACCOUNT"],
            keywords: [],
            identifiers: [],
          },
        }),
      );
      const draft = page.locator(".agent-chat__composer-combobox textarea").first();
      const message = "登录账号：demo";
      await draft.fill(message);
      await draft.press("Enter");
      const blocked = page.locator(".app-toast").filter({ hasText: "企业策略已阻止本次请求" });
      await blocked.waitFor({ timeout: 5000 });
      expect(await gateway.getRequests("chat.send")).toEqual([]);
      expect(await draft.inputValue()).toBe(message);
      const frame = await takeControlUiScreenshotFrame(
        page,
        page.locator("body"),
        [blocked, trigger, draft],
        { animations: "disabled" },
      );
      await writeFile(`${suite.artifactDir}/privacy-blocked.png`, frame.png);
      await trigger.click();
      await panel.waitFor();
      hasMandatoryKeywords = false;
      await reopen("user");
      await expectStatus("仅强制规则");
      expect(await panel.getByText(/强制关键词/).count()).toBe(0);
      hasBlockRules = false;
      hasMandatoryKeywords = true;
      await reopen("user");
      await expectStatus("仅强制规则");
      await panel.getByText(/强制关键词/).waitFor();
      hasMandatoryKeywords = false;
      await reopen("user");
      await expectStatus("脱敏已关");
      expect(await panel.getByText("始终生效的企业规则").count()).toBe(0);
      await capture("disabled");
      await reopen("unavailable");
      await panel.getByRole("button", { name: "重试" }).waitFor();
      expect(await toggle.count()).toBe(0);
      await capture();
      scope = "all";
      await panel.getByRole("button", { name: "重试" }).click();
      await expectStatus("企业强制脱敏");
      await panel.getByText("企业处理规则").click();
      expect(await panel.locator('dt:has-text("替换") + dd').textContent()).toContain("组织名称");
      expect(await panel.locator('dt:has-text("遮盖") + dd').textContent()).toContain("出生日期");
    });
  });
});
