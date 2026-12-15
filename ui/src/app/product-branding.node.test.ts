import { describe, expect, it } from "vitest";
import { controlUiProductBrandingPlugin } from "../../config/control-ui-product-branding.ts";
import html from "../../index.html?raw";

describe("Control UI product branding", () => {
  it("brands static copy and rendered wordmarks without changing internal identifiers", () => {
    const plugin = controlUiProductBrandingPlugin("Ask Pepio");
    const transform = plugin.transformIndexHtml;
    if (typeof transform !== "function") {
      throw new Error("expected transformIndexHtml hook");
    }
    const html =
      '<title>OpenClaw Control</title><link href="/favicon.svg"><link href="/manifest.webmanifest"><main id="openclaw-shell"><svg><use href="#openclaw-wordmark-letters" /></svg></main>';

    const branded = transform.call({} as never, html, {} as never);

    expect(branded).toContain("Ask Pepio Control");
    expect(branded).toContain(">AskPepio</text>");
    expect(branded).toContain('id="openclaw-shell"');
    expect(branded).toContain('href="/askpepio/favicon.svg"');
    expect(branded).toContain('href="/askpepio/manifest.webmanifest"');
  });

  it("brands both illustrations and the retry copy in the actual mount fallback", () => {
    const transform = controlUiProductBrandingPlugin("Ask Pepio").transformIndexHtml;
    if (typeof transform !== "function") throw new Error("expected HTML transform");
    const branded = transform.call({} as never, html, {} as never);
    expect(branded).toContain("Couldn’t reach AskPepio");
    expect(branded).not.toContain("https://docs.openclaw.ai/web/control-ui");
    expect(branded).toContain('id="askpepio-sidebar-mark"');
    expect(branded).toContain('id="askpepio-status-mark"');
    expect(branded).not.toContain('id="mount-fallback-mascot-shell"');
    expect(branded).not.toContain('id="mount-fallback-sidebar-shell"');
  });

  it("keeps relative public asset URLs relative in packaged builds", () => {
    const plugin = controlUiProductBrandingPlugin("Ask Pepio");
    const transform = plugin.transformIndexHtml;
    if (typeof transform !== "function") {
      throw new Error("expected transformIndexHtml hook");
    }

    const branded = transform.call(
      {} as never,
      '<link href="./favicon.svg"><link href="./manifest.webmanifest">',
      {} as never,
    );

    expect(branded).toContain('href="./askpepio/favicon.svg"');
    expect(branded).toContain('href="./askpepio/manifest.webmanifest"');
  });
});
