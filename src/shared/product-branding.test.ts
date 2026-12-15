import { describe, expect, it } from "vitest";
import { brandProductText, resolveProductDisplayName } from "./product-branding.js";

describe("server product branding", () => {
  it("preserves upstream copy without a distribution override", () => {
    expect(resolveProductDisplayName({})).toBe("OpenClaw");
    expect(brandProductText("OpenClaw ID", "OpenClaw")).toBe("OpenClaw ID");
  });

  it("matches the web brand for the development profile before sign-in", () => {
    expect(resolveProductDisplayName({ OPENCLAW_PROFILE: "dev" })).toBe("Ask Pepio");
    expect(
      resolveProductDisplayName({
        OPENCLAW_PROFILE: "dev",
        OPENCLAW_PRODUCT_DISPLAY_NAME: "OpenClaw",
      }),
    ).toBe("OpenClaw");
  });

  it("rebrands display copy from a normalized distribution override", () => {
    expect(resolveProductDisplayName({ OPENCLAW_PRODUCT_DISPLAY_NAME: " Ask Pepio " })).toBe(
      "Ask Pepio",
    );
    expect(brandProductText("OpenClaw ID", "Ask Pepio")).toBe("Ask Pepio ID");
  });
});
