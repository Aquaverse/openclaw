import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { takeControlUiScreenshotFrame } from "../test-helpers/control-ui-e2e-screenshot.ts";
import { installMockGateway } from "../test-helpers/control-ui-e2e.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";

const suite = createControlUiE2eSuite({ name: "Client-side enterprise privacy blocks" });

suite.define(() => {
  it.each(["chat", "new"])("keeps blocked %s messages and files in the composer", async (route) => {
    await suite.withPage({ viewport: { width: 1280, height: 900 } }, async ({ page }) => {
      const gateway = await installMockGateway(page, {
        featureMethods: ["sessions.create", "chat.send"],
        historyMessages: [{ role: "assistant", content: "Ready." }],
      });
      await page.addInitScript(() => {
        localStorage.setItem("openclaw.i18n.locale", "en");
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.dataset.askpepioAccount = "true";
        });
      });
      const requests: string[] = [];
      let gatewayOnly = false;
      await page.route("**/__askpepio/privacy/ruleset?agent_id=main", (rules) => {
        requests.push(rules.request().method());
        return rules.fulfill({
          json: {
            schema_version: 1,
            policy_version: gatewayOnly ? 5 : 4,
            categories: ["EMAIL"],
            keywords: [{ term: "Amber project", match: "standard" }],
            identifiers: gatewayOnly ? [] : [{ prefix: "DEMO-", digits: 4 }],
          },
        });
      });
      await page.goto(suite.server.baseUrl + route);
      const draft = page.locator(".agent-chat__composer-combobox textarea").first();
      const send = page.getByRole("button", {
        name: route === "new" ? "Start session" : "Send message",
        exact: true,
      });
      const toast = page.locator(".app-toast").filter({ hasText: "Your organization blocked" });
      const blocked = async (text: string) => {
        await draft.fill(text);
        await send.click();
        await toast.waitFor({ timeout: 5000 });
        expect(await draft.inputValue()).toBe(text);
        expect(await gateway.getRequests("chat.send")).toEqual([]);
        expect(await gateway.getRequests("sessions.create")).toEqual([]);
      };
      await blocked("Summarize the AMBER project");
      await toast.getByRole("button", { name: "Dismiss", exact: true }).click();
      await toast.waitFor({ state: "detached" });
      await page
        .locator(".agent-chat__file-input")
        .first()
        .setInputFiles({
          name: "report.csv",
          mimeType: "text/csv",
          buffer: Buffer.from("project,code\nexample,DEMO-1234"),
        });
      const remove = page.getByRole("button", { name: "Remove report.csv", exact: true });
      await remove.waitFor();
      await blocked("Summarize this report");
      expect(requests).toEqual(["GET", "GET"]);
      const frame = await takeControlUiScreenshotFrame(page, page.locator("body"), [toast, draft], {
        animations: "disabled",
      });
      await writeFile(`${suite.artifactDir}/blocked-${route}.png`, frame.png);
      if (route === "new") {
        await remove.click();
      } else {
        gatewayOnly = true;
      }
      await send.click();
      const request = await gateway.waitForRequest(
        route === "new" ? "sessions.create" : "chat.send",
      );
      expect(request.params).toMatchObject({ message: "Summarize this report" });
      if (gatewayOnly) {
        expect(request.params).toMatchObject({ attachments: [{ fileName: "report.csv" }] });
      }
    });
  });
});
