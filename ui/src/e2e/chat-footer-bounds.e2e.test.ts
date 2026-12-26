import { expect, it } from "vitest";
import { controlUiSessionUrl, installMockGateway } from "../test-helpers/control-ui-e2e.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";

const suite = createControlUiE2eSuite({
  name: "Chat footer accessibility",
  startServerBeforeBrowser: true,
});
suite.define(() => {
  it("separates resting and revealed actions, source, time and announcements", async () => {
    await suite.withPage({ viewport: { width: 1180, height: 760 } }, async ({ page }) => {
      const now = Date.now();
      await installMockGateway(page, {
        featureMethods: ["chat.metadata", "chat.startup", "sessions.rewind"],
        historyMessages: [
          {
            role: "user",
            content: "Check the report",
            timestamp: now - 60000,
            __openclaw: {
              id: "check",
              seq: 1,
              transport: { clients: [{ id: "cli", mode: "cli" }] },
            },
          },
          { role: "assistant", content: "Ready for review.", timestamp: now - 30000 },
        ],
      });
      await page.goto(controlUiSessionUrl(suite.server.baseUrl, "agent:main:main"));
      const group = page.locator(".chat-group.user");
      await group.locator(".chat-message-source").waitFor();
      for (const hover of [false, true]) {
        if (hover) {
          await group.locator(".chat-bubble").hover();
          for (const selector of [".chat-reply-btn", ".chat-group-rewind"]) {
            await group.locator(selector).click({ trial: true });
          }
        }
        for (const [first, second] of [
          [".chat-message-source", ".chat-group-timestamp"],
          [".chat-reply-btn", ".chat-group-rewind"],
          [".agent-chat__run-status-announcement", ".agent-chat__composer-combobox textarea"],
        ] as const) {
          const scope = first.startsWith(".agent") ? page : group;
          const a = await scope.locator(first).boundingBox();
          const b = await scope.locator(second).boundingBox();
          expect(a && b).toBeTruthy();
          if (a && b) {
            expect
              .soft(
                a.x + a.width <= b.x ||
                  b.x + b.width <= a.x ||
                  a.y + a.height <= b.y ||
                  b.y + b.height <= a.y,
                JSON.stringify({ hover, first, a, b }),
              )
              .toBeTruthy();
          }
        }
      }
      await group.locator(".chat-group-rewind").click();
      await page.locator(".chat-confirm-popover").waitFor();
    });
  });
});
