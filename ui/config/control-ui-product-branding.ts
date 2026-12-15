import type { Plugin } from "vite";
import { askPepioStatusMark } from "../../src/shared/askpepio-status-mark.ts";
import { productCopyName } from "../../src/shared/product-copy-name.ts";

/** Rewrites only static, user-visible HTML in branded distribution builds. */
export function controlUiProductBrandingPlugin(productName: string | undefined): Plugin {
  const name = productName?.trim();
  return {
    name: "control-ui-product-branding",
    transformIndexHtml(html) {
      if (!name || name === "OpenClaw") {
        return html;
      }
      const escapedName = name
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
      const copyName = productCopyName(escapedName);
      const brandedHtml = html
        .replace(/<title>OpenClaw Control<\/title>|OpenClaw/g, (match) =>
          match === "OpenClaw" ? copyName : `<title>${escapedName} Control</title>`,
        )
        .replaceAll(
          '<use href="#openclaw-wordmark-letters" />',
          `<text x="0" y="0" fill="currentColor" font-family="system-ui, sans-serif" font-size="82" font-weight="700">${copyName}</text>`,
        );
      if (name !== "Ask Pepio") {
        return brandedHtml;
      }
      const mark = askPepioStatusMark("mount-fallback__mascot-figure", "askpepio-status-mark");
      const sideMark = askPepioStatusMark("", "askpepio-sidebar-mark").replace(
        "<svg ",
        '<svg x="15" y="12" width="142" height="142" ',
      );
      return brandedHtml
        .replace(/<svg class="mount-fallback__mascot-figure"[\s\S]*?<\/svg\s*>/u, mark)
        .replace(
          /(<svg\s+class="mount-fallback__side-brand"[^>]*>)[\s\S]*?(<g fill="currentColor" transform=)/u,
          (_, start: string, letters: string) => start + sideMark + letters,
        )
        .replaceAll(
          /href="([./]*)(favicon\.svg|favicon-32\.png|apple-touch-icon\.png|manifest\.webmanifest)"/g,
          'href="$1askpepio/$2"',
        );
    },
  };
}
