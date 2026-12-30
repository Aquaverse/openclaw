import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { PRIVACY_BLOCK_NOTICE } from "../../../src/shared/privacy-block.ts";
import { takeControlUiScreenshotFrame } from "../test-helpers/control-ui-e2e-screenshot.ts";
import {
  chatSessionListResponse,
  controlUiSessionUrl,
  installMockGateway,
} from "./chat-flow.test-support.ts";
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
      for (const name of ["Redact message", "Redact attachments", "Show privacy protection log"]) {
        expect(await panel.getByRole("switch", { name }).isChecked()).toBe(false);
      }
      await panel.getByRole("switch", { name: "Show privacy protection log" }).click();
      await panel.getByText("Organization rules").click();
      const identity = panel.getByRole("group", { name: "Identity and documents" });
      expect(await identity.locator('dt:has-text("Mask") + dd').textContent()).toContain(
        "Dates of birth",
      );
      expect(await panel.getByRole("group", { name: "Tax and social insurance" }).count()).toBe(0);
      await panel.getByRole("group", { name: "Company information" }).scrollIntoViewIfNeeded();
      await panel.screenshot({ path: `${suite.artifactDir}/privacy-english.png` });
      await trigger.click();
      await page.locator(".new-session-page__message").fill("example");
      await gateway.deferNext("sessions.create");
      await page.getByRole("button", { name: "Start session", exact: true }).click();
      expect((await gateway.waitForRequest("sessions.create")).params).toMatchObject({
        piiReplace: false,
        piiShowReplacements: true,
      });
    });
  });

  it.each(["body", "attachment", "both"])(
    "renders private replacements only when the matching reply is present (%s)",
    async (scope) => {
      const viewport =
        scope === "body" ? { width: 400, height: 760 } : { width: 1280, height: 900 };
      await suite.withPage({ viewport }, async ({ page }) => {
        const sessionKey = "agent:main:main";
        await page.addInitScript(() => localStorage.setItem("openclaw.i18n.locale", "zh-CN"));
        const sessionId = "session:" + sessionKey;
        const gateway = await installMockGateway(page, {
          presenceUsers: [{ id: "reader", name: "Reader", self: true }],
          methodResponses: {
            "users.prefs.get": {
              status: "ok",
              entries: scope === "attachment" ? { "ui.fontChat": "system" } : {},
            },
            "sessions.list": modelSessionList(
              {
                key: sessionKey,
                sessionId,
                kind: "direct",
                updatedAt: 1,
                piiShowReplacements: true,
              },
              {},
            ),
          },
          historyMessages: [{ role: "user", content: "Example", timestamp: 1 }],
        });
        await page.goto(suite.server.baseUrl + "chat");
        await page.getByText("Example", { exact: true }).first().waitFor();
        const runId = "private-response";
        const payload = {
          sessionKey,
          sessionId,
          runId,
          notice: {
            replacements: [
              {
                source: "body",
                type: "EMAIL",
                original: "design-workshop-registration-contact@example.org",
                surrogate: "alias@example.org",
              },
              {
                source: "attachment",
                type: "ORGANIZATION",
                original: "青禾设计学院",
                surrogate: "星河艺术学院",
              },
            ].filter((row) => scope === "both" || row.source === scope),
          },
        };
        await gateway.emitGatewayEvent("chat.privacy", payload);
        const other = {
          replacements: [
            { type: "EMAIL", original: "different@example.org", surrogate: "other@example.org" },
          ],
        };
        await gateway.emitGatewayEvent("chat.privacy", {
          ...payload,
          sessionId: "other",
          notice: other,
        });
        await gateway.emitGatewayEvent("chat.privacy", {
          ...payload,
          runId: "other",
          notice: other,
        });
        const text = "明天上午 9:30 有一场设计分享会，请提前准备好演示材料。";
        await gateway.emitChatFinal({ runId, text });
        const reply = page.locator(".chat-text").filter({ hasText: text });
        await reply.waitFor();
        const log = page.locator(".chat-privacy-log");
        await log.locator("summary").click({ timeout: 5000 });
        const rows = log.locator("div");
        expect(await rows.count()).toBe(scope === "both" ? 2 : 1);
        const font = (el: Element) => getComputedStyle(el).fontFamily;
        const chatFont = await reply.evaluate(font);
        if (scope === "attachment") {
          expect(chatFont).not.toBe(await page.locator("body").evaluate(font));
        }
        const bubbles = (await page.locator(".chat-bubble").allTextContents()).join("");
        expect(bubbles).not.toContain("@example.org");
        for (const row of payload.notice.replacements) {
          const label = row.source === "attachment" ? "附件" : "正文";
          const line = rows.filter({ has: page.getByText(label, { exact: true }) });
          expect(await line.textContent()).toBe(`${label} ${row.original} → ${row.surrogate}`);
          for (const value of [row.original, row.surrogate]) {
            expect(await line.getByText(value, { exact: true }).evaluate(font)).toBe(chatFont);
            expect(bubbles).not.toContain(value);
          }
        }
        expect(await log.textContent()).not.toContain("different@example.org");
        expect(await log.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await log.screenshot({ path: suite.artifactDir + "/privacy-log.png" });
        await page.reload();
        await page.getByText("Example", { exact: true }).first().waitFor();
        expect(await log.count()).toBe(0);
      });
    },
  );

  it("keeps private replacements with their reply across session switches and page restoration", async () => {
    await suite.withPage({ viewport: { width: 1280, height: 900 } }, async ({ page }) => {
      const sessionKey = "agent:main:session-a";
      const sessionId = "session:" + sessionKey;
      const otherKey = "agent:main:session-b";
      const runId = "private-turn";
      const prompt = {
        role: "user",
        content: "Count these items.",
        timestamp: 1,
        __openclaw: { id: "question", seq: 1, idempotencyKey: runId + ":user" },
      };
      const reply = {
        role: "assistant",
        content: "Seven items",
        timestamp: 2,
        __openclaw: { id: "reply", seq: 2, runId },
      };
      const scenario = {
        sessionKey,
        methodResponses: {
          "sessions.list": chatSessionListResponse(
            [sessionKey, otherKey].map((key) => ({
              key,
              label: key,
              kind: "direct",
              updatedAt: 1,
              piiShowReplacements: true,
            })),
          ),
        },
        historyMessages: [prompt],
        sessionTranscripts: {
          [otherKey]: { messages: [{ ...reply, content: "Another conversation" }] },
        },
      };
      const gateway = await installMockGateway(page, scenario);
      await page.goto(controlUiSessionUrl(suite.server.baseUrl, sessionKey));
      const pane = page.locator('openclaw-chat-pane[aria-hidden="false"]');
      const log = pane.locator(".chat-privacy-log");
      await pane.getByText(prompt.content, { exact: true }).waitFor();
      await gateway.emitGatewayEvent("chat.privacy", {
        sessionKey,
        sessionId,
        runId,
        notice: {
          replacements: [
            { type: "EMAIL", original: "reader@example.org", surrogate: "alias@example.org" },
          ],
        },
      });
      await gateway.emitChatFinal({ runId, sessionKey, text: reply.content });
      await log.waitFor();
      await gateway.setHistoryMessages([prompt, reply]);
      const select = (key: string) =>
        page
          .locator(
            `.sidebar-recent-session[data-session-key="${key}"] a.sidebar-recent-session__link`,
          )
          .click();
      await select(otherKey);
      await pane.locator(".chat-text", { hasText: "Another conversation" }).waitFor();
      expect(await log.count()).toBe(0);
      await select(sessionKey);
      await pane.locator(".chat-text", { hasText: reply.content }).waitFor();
      await expect.poll(() => log.count()).toBe(1);
      // The fresh history row proves the new client has replaced the live view.
      const before = (await gateway.getRequests("connect")).length;
      const next = {
        role: "user",
        content: "Count again.",
        timestamp: 3,
        __openclaw: { id: "next", seq: 3 },
      };
      await gateway.setHistoryMessages([prompt, reply, next]);
      await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      });
      await gateway.waitForRequest("connect", { after: before });
      await pane.locator(".chat-text", { hasText: next.content }).waitFor();
      const savedReply = pane.locator(".chat-group.assistant", { hasText: reply.content });
      await savedReply.locator(".chat-privacy-log summary").click();
      expect(await log.textContent()).toContain("reader@example.org → alias@example.org");
      // Start a fresh document with only the saved transcript and no privacy event.
      const context = page.context();
      await page.close();
      const reopened = await context.newPage();
      await installMockGateway(reopened, { ...scenario, historyMessages: [prompt, reply] });
      await reopened.goto(controlUiSessionUrl(suite.server.baseUrl, sessionKey));
      const saved = reopened.locator(".chat-group.assistant", { hasText: reply.content });
      await saved.waitFor();
      await saved.locator(".chat-privacy-log summary").click({ timeout: 5000 });
      expect(await saved.locator(".chat-privacy-log").textContent()).toContain(
        "reader@example.org → alias@example.org",
      );
      await reopened.reload();
      await expect.poll(() => saved.locator(".chat-privacy-log").count()).toBe(1);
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
            openclawRunError: {
              runId: "blocked",
              summary,
              cause: {
                provider: "vllm",
                privacyBlock: {
                  reasons: [
                    { source: "body", category: "SECRET" },
                    { source: "body", category: "EMAIL" },
                    { source: "attachment", category: "PHONE" },
                    { source: "attachment", category: "EMAIL" },
                    { source: "body", category: "EMAIL" },
                  ],
                },
              },
            },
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
      let legacyActions = true;
      let futureRule = false;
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
                  CARD: legacyActions ? "mask" : "replace",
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
                extended_rules:
                  scope === "all"
                    ? {
                        WECHAT_ID: "replace",
                        US_BANK_NUMBER: legacyActions ? "mask" : "replace",
                        US_DRIVER_LICENSE: "mask",
                        US_SSN: "block",
                        DE_TAX_ID: legacyActions ? "off" : "block",
                        DE_SV_NUMBER: legacyActions ? "replace" : "block",
                        IBAN_CODE: legacyActions ? "block" : "replace",
                        OTHER_IP: "off",
                        ...(futureRule && { FUTURE_ID_2: "block" }),
                      }
                    : undefined,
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
      expect(await failure.locator(".chat-run-failure__title").textContent()).toContain(
        "这条消息不会作为对话历史发送给 AI。",
      );
      expect(await failure.locator(".chat-run-failure__title").textContent()).toContain(
        "正文命中「密码和凭据」、「电子邮箱」规则。附件命中「手机号」、「电子邮箱」规则。",
      );
      expect(
        await failure
          .locator(".chat-run-failure__title")
          .evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
      ).toBe(true);
      await failure.screenshot({ path: `${suite.artifactDir}/privacy-history.png` });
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
      const showLog = panel.getByRole("switch", { name: "显示隐私保护记录" });
      await panel.getByText(/本机加密保存当前账号最近 32 次记录/).waitFor();
      expect(await toggle.count()).toBe(1);
      expect(await showLog.isChecked()).toBe(false);
      expect(await panel.getByText("企业强制", { exact: true }).count()).toBe(2);
      await panel.getByText("企业处理规则").click();
      await panel.getByText("内网 IP").waitFor();
      const rules = panel.locator(".chat-privacy__rules");
      const group = (name: string) => rules.getByRole("group", { name, exact: true });
      expect(await rules.getByRole("heading").allTextContents()).toEqual([
        "身份与证件",
        "联系方式与地址",
        "金融账户",
        "税务与社保",
        "账号与凭据",
        "网络地址",
        "企业信息",
      ]);
      for (const name of ["金融账户", "税务与社保"]) {
        const actionSummary = group(name).locator("summary");
        expect(await actionSummary.textContent()).toContain("阻止发送");
        expect(await group(name).locator("dl").isVisible()).toBe(false);
        await actionSummary.click();
      }
      for (const [name, action, names] of [
        ["身份与证件", "替换", "姓名"],
        ["身份与证件", "遮盖", "出生日期、身份证号、美国驾照号码"],
        ["联系方式与地址", "替换", "手机号、电子邮箱、微信号、地址"],
        ["金融账户", "遮盖", "银行卡号、美国银行账号"],
        ["金融账户", "阻止发送", "国际银行账号"],
        ["税务与社保", "不处理", "德国税号"],
        ["税务与社保", "替换", "德国社会保险号"],
        ["税务与社保", "阻止发送", "美国社会保障号"],
        ["账号与凭据", "阻止发送", "登录账号、密码和凭据、公钥、私钥"],
        ["网络地址", "不处理", "内网 IP、其他 IP"],
        ["企业信息", "替换", "组织名称、企业关键词"],
      ] as const) {
        expect(
          await group(name).locator("dt", { hasText: action }).locator("+ dd").textContent(),
        ).toBe(names);
      }
      expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await capture("legacy-actions");
      legacyActions = false;
      await reopen("all");
      await group("金融账户").waitFor();
      for (const [name, action, names] of [
        ["金融账户", "替换", "银行卡号、美国银行账号、国际银行账号"],
        ["税务与社保", "阻止发送", "德国税号、德国社会保险号、美国社会保障号"],
      ] as const) {
        expect(await group(name).locator("summary").count()).toBe(0);
        expect(await group(name).locator("dt").allTextContents()).toEqual([action]);
        expect(await group(name).locator("dd").allTextContents()).toEqual([names]);
        expect(
          await group(name)
            .locator("dd")
            .evaluate(
              (el) => el.clientHeight <= Number.parseFloat(getComputedStyle(el).lineHeight),
            ),
        ).toBe(true);
      }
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
      await showLog.click();
      await expect.poll(() => showLog.isChecked()).toBe(true);
      expect((await gateway.getRequests("sessions.patch")).at(-1)?.params).toMatchObject({
        key: sessionKey,
        piiShowReplacements: true,
      });
      await trigger.click();
      await panel.waitFor({ state: "hidden" });
      await page.route("**/__askpepio/privacy/ruleset?agent_id=main", (route) =>
        route.fulfill({
          json: {
            schema_version: 1,
            policy_version: version,
            categories: ["ACCOUNT"],
            keywords: [{ match: "exact", term: "demo" }],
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
      expect(await blocked.textContent()).toContain("正文命中「登录账号」、「企业关键词」规则");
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
      futureRule = true;
      hasBlockRules = true;
      await panel.getByRole("button", { name: "重试" }).click();
      await expectStatus("企业强制脱敏");
      await panel.getByText("企业处理规则").click();
      expect(await group("企业信息").locator('dt:has-text("替换") + dd').textContent()).toContain(
        "组织名称",
      );
      expect(await group("身份与证件").locator('dt:has-text("遮盖") + dd').textContent()).toContain(
        "出生日期",
      );
      expect(await group("其他类型").locator('dt:has-text("阻止发送") + dd').textContent()).toBe(
        "FUTURE_ID_2",
      );
      expect(await rules.textContent()).not.toContain("chat.modelControls");
      await page.setViewportSize({ width: 400, height: 760 });
      await group("其他类型").scrollIntoViewIfNeeded();
      expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await panel.screenshot({ path: `${suite.artifactDir}/privacy-narrow.png` });
    });
  });
});
