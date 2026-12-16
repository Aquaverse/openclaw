import { productDisplayName } from "./product-branding.ts";

export type ProductShellPolicy = {
  hiddenPluginRailKeys: ReadonlySet<string>;
  hiddenSidebarEntries: ReadonlySet<string>;
  identityMenu: "full" | "settings-only";
  showAgentCreation: boolean;
  showHomeShortcut: boolean;
  showInbox: boolean;
  showReportIssue: boolean;
  alwaysShowAutomations: boolean;
  userAutomationsOnly: boolean;
  showPagesMenu: boolean;
  showPeopleSection: boolean;
  useProductBrandMark: boolean;
  visibleAgentIds: ReadonlySet<string> | null;
};

const ASK_PEPIO_HIDDEN_PLUGIN_RAIL_KEYS = new Set(["nexus-agent-core/goals"]);
const ASK_PEPIO_HIDDEN_SIDEBAR_ENTRIES = new Set(["route:plugins", "route:usage"]);
const ASK_PEPIO_VISIBLE_AGENT_IDS = new Set(["main"]);

/** Product-only chrome choices. Routes and capabilities remain registered and deep-linkable. */
export function resolveProductShellPolicy(productName: string): ProductShellPolicy {
  if (productName === "Ask Pepio") {
    return {
      hiddenPluginRailKeys: ASK_PEPIO_HIDDEN_PLUGIN_RAIL_KEYS,
      hiddenSidebarEntries: ASK_PEPIO_HIDDEN_SIDEBAR_ENTRIES,
      identityMenu: "settings-only",
      showAgentCreation: false,
      showHomeShortcut: false,
      showInbox: false,
      showReportIssue: false,
      alwaysShowAutomations: true,
      userAutomationsOnly: true,
      showPagesMenu: false,
      showPeopleSection: false,
      useProductBrandMark: true,
      visibleAgentIds: ASK_PEPIO_VISIBLE_AGENT_IDS,
    };
  }
  return {
    hiddenPluginRailKeys: new Set(),
    hiddenSidebarEntries: new Set(),
    identityMenu: "full",
    showAgentCreation: true,
    showHomeShortcut: true,
    showInbox: true,
    showReportIssue: true,
    alwaysShowAutomations: false,
    userAutomationsOnly: false,
    showPagesMenu: true,
    showPeopleSection: true,
    useProductBrandMark: false,
    visibleAgentIds: null,
  };
}

export const productShellPolicy = resolveProductShellPolicy(productDisplayName);
