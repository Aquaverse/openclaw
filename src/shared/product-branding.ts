export const DEFAULT_PRODUCT_DISPLAY_NAME = "OpenClaw";

/** Product-facing name supplied by a branded distribution's managed runtime. */
export function resolveProductDisplayName(env: NodeJS.ProcessEnv = process.env): string {
  return env.OPENCLAW_PRODUCT_DISPLAY_NAME?.trim() || DEFAULT_PRODUCT_DISPLAY_NAME;
}

/** Rebrand display copy without changing protocol, executable, or storage identifiers. */
export function brandProductText(value: string, productName = resolveProductDisplayName()): string {
  return productName === DEFAULT_PRODUCT_DISPLAY_NAME
    ? value
    : value.replaceAll(DEFAULT_PRODUCT_DISPLAY_NAME, productName);
}
import { escapeHtml } from "./html-escape.js";
import { openClawWordmarkSvg, openClawWordmarkTextSvg } from "./openclaw-wordmark.js";

/** Wordmark for self-contained server pages that cannot load branded app assets. */
export function renderProductWordmark(productName: string, textOnly = false): string {
  if (productName === DEFAULT_PRODUCT_DISPLAY_NAME) {
    return textOnly ? openClawWordmarkTextSvg : openClawWordmarkSvg;
  }
  const text = escapeHtml(productName);
  return `<span class="wordmark${textOnly ? " wordmark-text" : ""}" role="img" aria-label="${text}">${text}</span>`;
}
