import { productCopyName } from "../../src/shared/product-copy-name.ts";

const configuredProductName = import.meta.env?.VITE_OPENCLAW_PRODUCT_NAME?.trim();

export const productDisplayName = configuredProductName || "OpenClaw";
export const isBrandedProduct = productDisplayName !== "OpenClaw";

const askPepioAssetDirectory = "askpepio";
type ProductPublicAsset =
  | "apple-touch-icon.png"
  | "favicon-32.png"
  | "favicon.ico"
  | "favicon.svg"
  | "manifest.webmanifest";

/** Keep upstream assets intact while branded builds select their own public artwork. */
export function productPublicAssetName<T extends ProductPublicAsset>(
  asset: T,
): T | `askpepio/${T}` {
  return productDisplayName === "Ask Pepio" ? `${askPepioAssetDirectory}/${asset}` : asset;
}

/** Rebrand user-facing copy without changing protocol, type, or storage names. */
export function brandProductText(value: string): string {
  return isBrandedProduct
    ? value.replaceAll("OpenClaw", productCopyName(productDisplayName))
    : value;
}
