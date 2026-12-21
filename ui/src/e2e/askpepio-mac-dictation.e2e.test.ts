import { expect, it } from "vitest";
import { createControlUiSessionRow as sessionRow } from "../test-helpers/control-ui-session-fixtures.ts";
import {
  controlUiSessionUrl,
  createSessionManagementE2eSuite,
  installMockGateway,
  sessionsListResponse,
} from "./session-management.test-support.ts";

const suite = createSessionManagementE2eSuite();
suite.define(() => {
  it("opens the macOS microphone picker by pointer and holds it open on pointer exit", async () => {
    await suite.withPage({ locale: "en-US" }, async ({ page }) => {
      const key = "agent:main:dictation";
      await page.addInitScript(() => {
        Object.defineProperty(window, "webkit", {
          value: { messageHandlers: { askPepioDictation: { postMessage() {} } } },
          configurable: true,
        });
      });
      await installMockGateway(page, {
        methodResponses: {
          "sessions.list": sessionsListResponse([sessionRow(key, "Example", Date.now())]),
        },
        sessionKey: key,
      });
      await page.goto(controlUiSessionUrl(suite.server.baseUrl, key));
      const voice = page.locator(".chat-send-btn--voice").first();
      await voice.waitFor();
      const mic = page.locator(".chat-talk-input-picker__trigger").first();
      const bounds = await mic.boundingBox();
      const voiceBounds = await voice.boundingBox();
      expect(bounds!.width).toBeGreaterThan(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(voiceBounds!.x);
      expect(await mic.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("auto");
      await voice.hover();
      await mic.click({ timeout: 3000 });
      await page.mouse.move(0, 0);
      await expect.poll(() => mic.getAttribute("aria-expanded")).toBe("true");
      expect(await mic.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("auto");
    });
  });
});
