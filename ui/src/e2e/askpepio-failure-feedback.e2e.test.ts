import path from "node:path";
import { expect, it } from "vitest";
import { controlUiSessionUrl, installMockGateway } from "../test-helpers/control-ui-e2e.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";

const suite = createControlUiE2eSuite({ name: "Ask Pepio error feedback" });
suite.define(() => {
  it("shows failure details without the upstream issue link", async () => {
    await suite.withPage({ viewport: { width: 1160, height: 850 } }, async ({ page }) => {
      const sessionKey = "agent:main:main";
      const summary = "Automation has no recorded inference account.";
      await installMockGateway(page, {
        sessionKey,
        historyMessages: [
          { role: "user", content: "Check the example automation.", timestamp: 1 },
          {
            role: "custom",
            content: summary,
            timestamp: 2,
            customType: "run-failed-before-reply",
            openclawRunError: { runId: "example-automation", summary },
          },
        ],
      });
      await page.goto(controlUiSessionUrl(suite.server.baseUrl, sessionKey));
      const notice = page.locator(".chat-run-failure");
      await notice.locator(".chat-run-failure__toggle").click();
      const details = notice.locator(".chat-run-failure__log");
      await details.waitFor();
      expect(await details.textContent()).toBe(summary);
      expect(await notice.locator(".report-issue-link").count()).toBe(0);
      await notice
        .locator('[role="dialog"]')
        .screenshot({ path: path.join(suite.artifactDir, "askpepio-cron-error.png") });
    });
  });
});
