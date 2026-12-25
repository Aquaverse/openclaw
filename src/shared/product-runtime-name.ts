import { productCopyName } from "./product-copy-name.js";

export const DEFAULT_PRODUCT_DISPLAY_NAME = "OpenClaw";

/** Product-facing name supplied by a branded distribution's managed runtime. */
export function resolveProductDisplayName(env: NodeJS.ProcessEnv = process.env): string {
  return (
    env.OPENCLAW_PRODUCT_DISPLAY_NAME?.trim() ||
    (env.OPENCLAW_PROFILE === "dev"
      ? env.VITE_OPENCLAW_PRODUCT_NAME?.trim() || "Ask Pepio"
      : DEFAULT_PRODUCT_DISPLAY_NAME)
  );
}

/** Name used in sentences, distinct from the window title. */
export function runtimeProductName(): string {
  return typeof process === "undefined"
    ? DEFAULT_PRODUCT_DISPLAY_NAME
    : productCopyName(resolveProductDisplayName());
}

/** Use only on fixed application copy, before inserting any external values. */
export function productMessage(copy: string, name = runtimeProductName()): string {
  if (name === DEFAULT_PRODUCT_DISPLAY_NAME) {
    return copy;
  }
  const text =
    name === "AskPepio"
      ? copy
          .replace(
            / or run `openclaw (?:configure|logs --follow|update status)`(?: in your terminal)?/gu,
            "",
          )
          .replace(
            "Run `openclaw doctor --fix`, then try again.",
            "Restart AskPepio and try again.",
          )
          .replace(
            "Ask the Gateway operator to try `openclaw doctor --fix`.",
            "Contact support to check the Gateway.",
          )
      : copy;
  return text.replaceAll("OpenClaw", () => name);
}
