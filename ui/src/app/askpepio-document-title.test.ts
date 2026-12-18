import { expect, it, vi } from "vitest";
import { resolveThemeBranding } from "../../../packages/gateway-protocol/src/theme.ts";
import { formatDocumentTitle, pageTitleForRoute } from "../app-navigation.ts";
import { APP_ROUTE_IDS } from "../app-route-paths.ts";
import { askBrandLabel } from "../components/theme-brand-label.ts";

vi.mock(import("../product-branding.ts"), async (original) => ({
  ...(await original()),
  productDisplayName: "Ask Pepio",
  isBrandedProduct: true,
}));

const { brandName } = resolveThemeBranding(undefined);

it.each(APP_ROUTE_IDS)("uses the packaged window brand on %s", (route) => {
  const context = route === "custodian" ? askBrandLabel() : pageTitleForRoute(route);
  const title = formatDocumentTitle({ context, brandName });
  expect(title).toMatch(/Ask Pepio$/);
  expect(title).not.toContain("OpenClaw");
  expect(title).not.toContain("Ask Pepio — Ask Pepio");
});

it("preserves session text, attention counts and custom theme names", () => {
  const context = "Demo - Email自动总结";
  expect(formatDocumentTitle({ context, brandName, attentionCount: 2 })).toBe(
    "(2) Demo - Email自动总结 — Ask Pepio",
  );
  expect(formatDocumentTitle({ context: "OpenClaw notes", brandName })).toBe(
    "OpenClaw notes — Ask Pepio",
  );
  expect(formatDocumentTitle({ context, brandName: "Northstar" })).toBe(
    "Demo - Email自动总结 — Northstar",
  );
});
