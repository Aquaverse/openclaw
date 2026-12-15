import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { handleAskPepioBrowser } from "../../../src/askpepio/browser-login.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";

const suite = createControlUiE2eSuite({ name: "AskPepio verified workspace handoff" });

suite.define(() => {
  it("waits through a live but starting workspace and uses the original grant", async () =>
    suite.withPage({}, async ({ page }) => {
      let started = false;
      let probes = 0;
      let workspaceRequests = 0;
      const accountService = "https://accounts.example.test";
      const originalFetch = globalThis.fetch;
      const verify = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation((url, options) =>
          String(url) === accountService + "/v1/auth/code"
            ? Promise.resolve(Response.json({ challenge_id: "fixture" }))
            : String(url) === accountService + "/v1/auth/login"
              ? Promise.resolve(Response.json({ ap_user_id: "fixture" }))
              : originalFetch(url, options),
        );
      const server = createServer(async (req, res) => {
        if (
          req.url === "/__askpepio/login" ||
          (req.url === "/workspace" && !probes && req.method === "GET")
        ) {
          await handleAskPepioBrowser(req, res, req.url, {
            accounts: accountService,
            activate: async () => ({ secret: "fixture", fragment: "#original-grant" }),
            ready: () => {},
          });
        } else if (req.url === "/startupz" || req.url === "/health") {
          probes++;
          const live = req.url === "/health";
          res.writeHead(started || live ? 200 : 503, { "Content-Type": "application/json" }).end(
            JSON.stringify({
              ok: started || live,
              status: live ? "live" : started ? "started" : "starting",
            }),
          );
        } else if (req.url === "/workspace") {
          workspaceRequests++;
          res.end("B workspace");
        } else {
          res.writeHead(404).end();
        }
      });
      try {
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test port");
        const origin = "http://127.0.0.1:" + address.port;
        await page.goto(origin + "/workspace");
        await page.locator('[name="email"]').fill("b@example.test");
        await page.getByRole("button").click();
        await page.locator('[name="code"]').fill("123456");
        await page.getByRole("button").click();
        await expect.poll(() => probes).toBeGreaterThan(0);
        expect(workspaceRequests).toBe(0);
        expect(await page.locator('a[href*="/workspace"]').count()).toBe(0);
        started = true;
        await page.waitForURL(origin + "/workspace#original-grant");
        expect(workspaceRequests).toBe(1);
        expect(
          verify.mock.calls.filter(([url]) => String(url) === accountService + "/v1/auth/login"),
        ).toHaveLength(1);
      } finally {
        verify.mockRestore();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }));
});
