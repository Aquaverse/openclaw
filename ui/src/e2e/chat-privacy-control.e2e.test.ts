import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { PRIVACY_BLOCK_NOTICE } from "../../../src/shared/privacy-block.ts";
import { takeControlUiScreenshotFrame } from "../test-helpers/control-ui-e2e-screenshot.ts";
import { installMockGateway } from "../test-helpers/control-ui-e2e.ts";
import { modelSessionList } from "./chat-runtime-fixtures.test-support.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";

const suite = createControlUiE2eSuite({ name: "Control UI enterprise privacy controls" });

suite.define(() => {
  it("applies the current enterprise privacy policy in a running chat", async () => {
    await suite.withPage({ viewport: { width: 1280, height: 900 } }, async ({ page }) => {
      const sessionKey = "agent:main:main";
      const summary = `Your request couldn't be completed: ${PRIVACY_BLOCK_NOTICE}`;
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
            content: summary,
            timestamp: 2,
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
                  ACCOUNT: "block",
                  SECRET: "block",
                  PUBLIC_KEY: "block",
                  PRIVATE_KEY: "block",
                  TERM: "replace",
                },
                has_block_rules: true,
                has_mandatory_keywords: true,
              },
            }),
      );
      await page.goto(`${suite.server.baseUrl}chat`);
      const trigger = page.locator(".agent-chat__input .chat-controls__privacy");
      const failure = page.locator(".chat-run-failure");
      await failure.getByText(/企业策略已阻止本次请求/).waitFor();
      expect(await failure.locator(".chat-run-failure__retry").count()).toBe(0);
      const panel = page.getByRole("dialog", { name: "敏感信息脱敏" });
      const capture = async () => {
        const frame = await takeControlUiScreenshotFrame(
          page,
          page.locator("body"),
          [trigger, panel],
          {
            elements: [trigger, panel],
            animations: "disabled",
          },
        );
        await writeFile(`${suite.artifactDir}/privacy-${scope}.png`, frame.png);
      };
      await trigger.waitFor();
      await expect.poll(() => trigger.textContent()).toContain("附件强制脱敏 · 正文关");
      await trigger.click();
      const toggle = panel.getByRole("switch");
      await panel.getByText("企业强制", { exact: true }).waitFor();
      await capture();
      await toggle.click();
      expect((await gateway.waitForRequest("sessions.patch")).params).toMatchObject({
        key: sessionKey,
        piiReplace: true,
      });
      await expect.poll(() => trigger.textContent()).toContain("附件强制脱敏 · 正文开");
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
      expect(await toggle.count()).toBe(0);
      expect(await panel.getByText("企业强制", { exact: true }).count()).toBe(2);
      await panel.getByText("企业处理规则").click();
      await panel.getByText("内网 IP").waitFor();
      await capture();
      await reopen("user");
      await panel.getByRole("switch", { name: "正文和附件脱敏" }).waitFor();
      expect(await toggle.isChecked()).toBe(true);
      await capture();
      await toggle.click();
      expect(
        (await gateway.waitForRequest("sessions.patch", { match: { piiReplace: false } })).params,
      ).toMatchObject({ key: sessionKey });
      await expect.poll(() => trigger.textContent()).toContain("可选脱敏已关");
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
      await reopen("unavailable");
      await panel.getByRole("button", { name: "重试" }).waitFor();
      expect(await toggle.count()).toBe(0);
      scope = "all";
      await panel.getByRole("button", { name: "重试" }).click();
      await expect.poll(() => trigger.textContent()).toContain("强制全部脱敏");
    });
  });
});
