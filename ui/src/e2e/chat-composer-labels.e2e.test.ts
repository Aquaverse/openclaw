import { expect, it } from "vitest";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";
import { installMockGateway } from "./new-session-page.test-support.ts";
const suite = createControlUiE2eSuite({ name: "Composer controls" });
suite.define(() => {
  it("keeps permissions, thinking and actions readable in a narrow new session", async () => {
    await suite.withPage(
      { viewport: { width: 960, height: 720 }, locale: "zh-CN" },
      async ({ page }) => {
        const thinkingLevels = ["off", "low", "high"].map((id) => ({ id, label: id }));
        await installMockGateway(page, {
          agentModel: "openai/test-model",
          models: [
            {
              id: "test-model",
              provider: "openai",
              name: "Test model",
              reasoning: true,
              thinkingLevels,
              supportsPiiReplace: true,
            },
          ],
          sessions: [],
          featureMethods: ["chat.metadata", "chat.startup", "sessions.create"],
          methodResponses: {
            "agents.list": {
              agents: [
                {
                  id: "main",
                  name: "Main",
                  model: { primary: "openai/test-model" },
                  defaultPermissionMode: "full",
                  thinkingDefault: "off",
                  thinkingLevels,
                },
              ],
              defaultId: "main",
              mainKey: "main",
              scope: "agent",
            },
          },
        });
        await page.goto(suite.server.baseUrl + "new");
        const effort = page.locator("[data-chat-thinking-select]");
        await effort.waitFor();
        expect(
          await page
            .locator(".chat-controls__permission-label")
            .evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        expect(await effort.textContent()).toContain("关闭");
        expect(await page.locator("[data-chat-permission-select]").textContent()).toContain(
          "无需确认",
        );
        for (const selector of [
          "[data-chat-model-select]",
          ".chat-send-btn--voice",
          ".new-session-page__start-submit",
        ]) {
          const box = await page.locator(selector).boundingBox();
          expect(box && box.width > 0 && box.x + box.width <= 960).toBe(true);
        }
      },
    );
  });
});
