import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("removes desktop-inapplicable CLI recovery from AskPepio errors and settings", async () => {
  vi.stubEnv("VITE_OPENCLAW_PRODUCT_NAME", "Ask Pepio");
  const { formatUiError, formatUiErrorDetails } = await import("./lib/format-error.ts");
  const { productSettingsCopy } = await import("./product-branding.ts");
  for (const text of [
    "This model was not found. Choose another model in the OpenClaw app or run `openclaw configure`.",
    "OpenClaw couldn't finish this reply. For details, open Settings → Logs in the OpenClaw app or run `openclaw logs --follow` in your terminal.",
    "OpenClaw couldn't read this conversation's history. Ask the Gateway operator to try `openclaw doctor --fix`.",
  ]) {
    for (const format of [formatUiError, formatUiErrorDetails]) {
      expect(format(text)).not.toMatch(/openclaw/i);
      expect(format(text)).toContain("AskPepio");
    }
  }
  expect(
    productSettingsCopy(
      "cron.deliveryModeRequired",
      "Choose a delivery mode explicitly, or run openclaw doctor --fix to repair legacy settings.",
    ),
  ).not.toContain("openclaw");
  expect(formatUiError("Check openclaw.json")).toBe("Check openclaw.json");
});
