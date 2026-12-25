import { askPepioStatusMark } from "./askpepio-status-mark.js";
import { escapeHtml } from "./html-escape.js";
import { renderOpenClawMascot } from "./openclaw-mascot.js";
import { openClawWordmarkSvg, openClawWordmarkTextSvg } from "./openclaw-wordmark.js";
import { DEFAULT_PRODUCT_DISPLAY_NAME, resolveProductDisplayName } from "./product-runtime-name.js";

export { DEFAULT_PRODUCT_DISPLAY_NAME, resolveProductDisplayName };

/** Rebrand display copy without changing protocol, executable, or storage identifiers. */
export function brandProductText(value: string, productName = resolveProductDisplayName()): string {
  return productName === DEFAULT_PRODUCT_DISPLAY_NAME
    ? value
    : value.replaceAll(DEFAULT_PRODUCT_DISPLAY_NAME, productName);
}

/** Wordmark for self-contained server pages that cannot load branded app assets. */
export function renderProductWordmark(productName: string, textOnly = false): string {
  if (productName === DEFAULT_PRODUCT_DISPLAY_NAME) {
    return textOnly ? openClawWordmarkTextSvg : openClawWordmarkSvg;
  }
  const text = escapeHtml(productName);
  return `<span class="wordmark${textOnly ? " wordmark-text" : ""}" role="img" aria-label="${text}">${text}</span>`;
}

export function renderProductStatusMark(productName: string): string {
  return productName === "Ask Pepio"
    ? `<span class="mascot" aria-hidden="true">${askPepioStatusMark("mascot-figure", "askpepio-status-mark")}</span>`
    : renderOpenClawMascot("openclaw-mascot-shell");
}
