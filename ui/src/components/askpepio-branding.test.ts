/* @vitest-environment jsdom */
import { createComponent } from "solid-js";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { mountSolid } from "../test-helpers/mount-solid.ts";

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("VITE_OPENCLAW_PRODUCT_NAME", "Ask Pepio");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

it("keeps branded connection recovery free of upstream commands and documentation", async () => {
  const { mountFailure } = await import("./login-gate.test-support.ts");
  for (const code of [
    "AUTH_BOOTSTRAP_TOKEN_INVALID",
    "PROTOCOL_MISMATCH",
    "PAIRING_REQUIRED",
    null,
  ]) {
    const gate = await mountFailure("Connection failed", code);
    expect(gate.querySelector(".login-gate__failure-title")?.textContent).toBeTruthy();
    expect(gate.textContent).not.toMatch(/openclaw|pnpm ui:dev/i);
    expect(gate.querySelector('a[href*="openclaw.ai"]')).toBeNull();
  }
});

it("keeps the plugin entry without advertising upstream downloads", async () => {
  const { Apps } = await import("../pages/apps/view.tsx");
  mountSolid(() => createComponent(Apps, { onNavigate: vi.fn() }));
  expect(document.querySelector(".apps-card__cta")).toBeTruthy();
  expect(document.querySelector('.apps-page a[href*="openclaw"]')).toBeNull();
});
