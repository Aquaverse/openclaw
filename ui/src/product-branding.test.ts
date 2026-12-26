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

it("uses one branded suffix for settings and previously formatted page titles", async () => {
  vi.stubEnv("VITE_OPENCLAW_PRODUCT_NAME", "Ask Pepio");
  const {
    formatDocumentTitle,
    titleForRoute,
    visibleSettingsNavigationGroups,
    SIDEBAR_NAV_ROUTES,
  } = await import("./app-navigation.ts");
  const settings = visibleSettingsNavigationGroups(true).flatMap((group) => group.routes);
  for (const route of [
    ...SIDEBAR_NAV_ROUTES,
    ...settings,
    "chat",
    "custodian",
    "templates",
    "workboard",
    "skills",
    "skill-workshop",
    "worktrees",
    "memory-import",
    "ai-agents",
    "model-setup",
    "lobsterdex",
  ] as const) {
    const title = formatDocumentTitle({ context: titleForRoute(route), brandName: "OpenClaw" });
    expect(title, route).toMatch(/Ask Pepio$/u);
    expect(title, route).not.toContain("— OpenClaw");
  }
  expect(formatDocumentTitle({ context: "Logs — OpenClaw", brandName: " OpenClaw " })).toBe(
    "Logs — Ask Pepio",
  );
  expect(formatDocumentTitle({ context: "About OpenClaw plugins", brandName: "Custom" })).toBe(
    "About OpenClaw plugins — Custom",
  );
});

it("brands device copy and progress without rewriting protocol identifiers", async () => {
  vi.stubEnv("VITE_OPENCLAW_PRODUCT_NAME", "Ask Pepio");
  const { productSettingsCopy } = await import("./product-branding.ts");
  expect(
    productSettingsCopy("openclawId.bindingSuperseded", "此 claw 正在使用更新的密钥", "zh-CN"),
  ).toBe("此 AskPepio 正在使用更新的密钥");
  expect(
    productSettingsCopy(
      "configHints.gateway%2EopenclawId%2Eenabled.help.demo",
      "关联 claw 需要 relayUrl",
      "zh-CN",
    ),
  ).toBe("关联 AskPepio 需要 relayUrl");
  expect(productSettingsCopy("chat.progressLabels.lobstering", "捕龙虾中", "zh-CN")).toBe("处理中");
  expect(productSettingsCopy("configHints.browser.driver.help", "clawd", "zh-CN")).toBe("clawd");
});
