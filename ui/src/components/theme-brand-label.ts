import { currentThemeBranding } from "../app/theme-branding.ts";
import { t } from "../i18n/index.ts";
import { isBrandedProduct, productDisplayName } from "../product-branding.ts";

export function askBrandLabel(translate: typeof t = t): string {
  const brand = isBrandedProduct ? productDisplayName : currentThemeBranding().brandName;
  if (brand === "OpenClaw") {
    return translate("nav.askOpenClaw");
  }
  const label = translate("nav.askBrand", { brand });
  return brand.startsWith("Ask ") && label === `Ask ${brand}` ? brand : label;
}
