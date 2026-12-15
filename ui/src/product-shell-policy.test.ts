import { describe, expect, it } from "vitest";
import { resolveProductShellPolicy } from "./product-shell-policy.ts";

describe("product shell policy", () => {
  it("keeps the full upstream OpenClaw shell", () => {
    const policy = resolveProductShellPolicy("OpenClaw");
    expect(policy).toMatchObject({
      identityMenu: "full",
      showAgentCreation: true,
      showHomeShortcut: true,
      showInbox: true,
      showReportIssue: true,
      showPagesMenu: true,
      showPeopleSection: true,
      useProductBrandMark: false,
      visibleAgentIds: null,
    });
    expect(policy.hiddenPluginRailKeys.size).toBe(0);
    expect(policy.hiddenSidebarEntries.size).toBe(0);
  });

  it("reduces only Ask Pepio chrome while preserving underlying routes", () => {
    const policy = resolveProductShellPolicy("Ask Pepio");
    expect(policy).toMatchObject({
      identityMenu: "settings-only",
      showAgentCreation: false,
      showHomeShortcut: false,
      showInbox: false,
      showReportIssue: false,
      showPagesMenu: false,
      showPeopleSection: false,
      useProductBrandMark: true,
    });
    expect([...policy.hiddenPluginRailKeys]).toEqual(["nexus-agent-core/goals"]);
    expect([...policy.hiddenSidebarEntries]).toEqual(["route:plugins", "route:usage"]);
    expect([...policy.visibleAgentIds!]).toEqual(["main"]);
  });
});
