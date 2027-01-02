/* @vitest-environment jsdom */
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ControlUiHost } from "../../../src/plugin-sdk/control-ui.js";
import type { GatewayBrowserClient, GatewayControlUiPluginTab } from "../api/gateway.ts";
import { i18n } from "../i18n/index.ts";
import type {
  ControlUiContributions,
  ControlUiRegistration,
} from "../plugins/control-ui-capability.ts";
import "../plugins/control-ui-contributions.solid.tsx";
import { productShellPolicy, resolveProductShellPolicy } from "../product-shell-policy.ts";
import { selectSidebarView } from "../test-helpers/app-sidebar-setup.ts";
import "../test-helpers/app-sidebar-suite.ts";
import {
  createContext,
  createGatewayHarness,
  createSessionsHarness,
  mountSidebarContext,
  type SidebarLifecycleState,
} from "../test-helpers/app-sidebar.ts";
import { settleLitElement } from "../test-helpers/lit-settle.ts";

const dailyKey = "plugin:briefing/daily";
const fleetKey = "plugin:fleet/overview";

function pageRow(sidebar: SidebarLifecycleState, key: string) {
  return sidebar.querySelector<HTMLElement>(`.sidebar-pages [data-sidebar-entry="${key}"]`);
}

function pageEntry(sidebar: SidebarLifecycleState, key: string) {
  const row = pageRow(sidebar, key)!;
  const entry = {
    row,
    link: row.querySelector<HTMLAnchorElement>("a")!,
    icon: row.querySelector<SVGSVGElement>("svg")!,
    label: row.querySelector<HTMLElement>(".nav-item__text")!,
  };
  expect(Object.values(entry)).not.toContain(null);
  return entry;
}

function expectRetained(before: ReturnType<typeof pageEntry>, after: ReturnType<typeof pageEntry>) {
  for (const field of ["row", "link", "icon", "label"] as const) {
    expect(after[field], field).toBe(before[field]);
  }
}

async function fixture(registryStatus = "complete") {
  const gateway = createGatewayHarness({} as GatewayBrowserClient);
  const sessions = createSessionsHarness("main", ["agent:main:main"]);
  const context = createContext(gateway.gateway, sessions.sessions);
  let tab: GatewayControlUiPluginTab = {
    pluginId: "briefing",
    id: "daily",
    label: "Daily work briefing",
    icon: "fileText",
  };
  const publishTab = (patch: Partial<GatewayControlUiPluginTab> = {}) => {
    tab = { ...tab, ...patch };
    gateway.publish({ hello: { ...gateway.gateway.snapshot.hello!, controlUiTabs: [tab] } });
  };
  publishTab();
  const listeners = new Set<() => void>();
  const abort = new AbortController();
  onTestFinished(() => abort.abort());
  const openPage = vi.fn();
  // This external registry fixture exposes only navigation, the host service used by these links.
  const host = {
    navigation: { pageHref: () => "/plugin/fleet/overview", openPage },
  } as unknown as ControlUiHost;
  const fleet: ControlUiRegistration<ControlUiContributions["navigation"]> = {
    key: "fleet/overview",
    pluginId: "fleet",
    value: { id: "overview", label: "OpenClaw Fleet", icon: "server", page: { id: "overview" } },
    host,
    signal: abort.signal,
  };
  const registrations: {
    [K in keyof ControlUiContributions]: ControlUiRegistration<ControlUiContributions[K]>[];
  } = {
    pages: [],
    navigation: [fleet],
    panels: [],
    actions: [],
    accessories: [],
    widgets: [],
    inlineViews: [],
    replacements: [],
  };
  const plugins = Object.assign(context.plugins, {
    revision: 0,
    registryStatus,
    registrations: <K extends keyof ControlUiContributions>(kind: K) =>
      registrations[kind].map((entry) => ({ ...entry })),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const notifyPlugins = () => {
    plugins.revision += 1;
    listeners.forEach((listener) => listener());
  };
  const { sidebar, provider } = await mountSidebarContext(context);
  sidebar.activeRouteId = "plugin";
  sidebar.activePluginTabId = "briefing/daily";
  await selectSidebarView(sidebar, "pages");
  await vi.waitFor(() => expect(pageRow(sidebar, "route:usage")).not.toBeNull());
  return {
    sidebar,
    provider,
    gateway,
    plugins,
    sessions,
    publishTab,
    notifyPlugins,
    registrations,
    fleet,
    listeners,
    openPage,
  };
}

describe("Pages navigation identity", () => {
  it.each(["revision", "session", "registry", "hello"] as const)(
    "retains page rows, icons and keyboard focus across a %s update",
    async (update) => {
      const { sidebar, sessions, publishTab, notifyPlugins } = await fixture();
      const before = ["route:usage", dailyKey, fleetKey].map((key) => ({
        key,
        entry: pageEntry(sidebar, key),
      }));
      const usage = pageEntry(sidebar, "route:usage");
      usage.link.focus();
      if (update === "revision") {
        sidebar.invalidate();
      } else if (update === "session") {
        const result = sessions.sessions.state.result!;
        sessions.publish({
          result: {
            ...result,
            sessions: result.sessions.map((row) =>
              Object.assign({}, row, { updatedAt: row.updatedAt! + 1 }),
            ),
          },
        });
      } else if (update === "registry") {
        notifyPlugins();
      } else {
        publishTab();
      }
      await settleLitElement(sidebar);
      for (const { key, entry: previous } of before) {
        expectRetained(previous, pageEntry(sidebar, key));
      }
      expect(document.activeElement).toBe(usage.link);
      expect(pageEntry(sidebar, dailyKey).link.getAttribute("aria-current")).toBe("page");
    },
  );

  it("updates selection, locale and availability without freezing links or pin actions", async () => {
    const { sidebar } = await fixture();
    const usage = pageEntry(sidebar, "route:usage");
    sidebar.activeRouteId = "usage";
    await settleLitElement(sidebar);
    expect(usage.link.getAttribute("aria-current")).toBe("page");
    expect(usage.link.classList.contains("nav-item--active")).toBe(true);
    expect(pageEntry(sidebar, dailyKey).link.hasAttribute("aria-current")).toBe(false);
    const navigate = vi.fn();
    sidebar.onNavigate = navigate;
    usage.link.click();
    expect(navigate).toHaveBeenCalledExactlyOnceWith("usage", undefined);
    sidebar.sidebarEntries = [];
    sidebar.onUpdateSidebarEntries = (entries) => {
      sidebar.sidebarEntries = entries;
    };
    await settleLitElement(sidebar);
    const pin = usage.row.parentElement!.querySelector<HTMLButtonElement>(".sidebar-pages__pin")!;
    pin.click();
    await settleLitElement(sidebar);
    expect(sidebar.sidebarEntries).toEqual(["route:usage"]);
    expect(pin.getAttribute("aria-label")).toContain("Unpin");
    pin.click();
    await settleLitElement(sidebar);
    expect(sidebar.sidebarEntries).toEqual([]);
    onTestFinished(() => i18n.setLocale("en"));
    await i18n.setLocale("de");
    await vi.waitFor(() => expect(usage.label.textContent).toBe("Nutzung"));
    sidebar.enabledRouteIds = ["meetings"];
    await settleLitElement(sidebar);
    expect(pageRow(sidebar, "route:usage")).toBeNull();
    const meetings = pageEntry(sidebar, "route:meetings");
    sidebar.enabledRouteIds = ["meetings", "usage"];
    await settleLitElement(sidebar);
    expect(pageEntry(sidebar, "route:meetings").row).toBe(meetings.row);
    expect(pageEntry(sidebar, "route:usage").link.getAttribute("aria-current")).toBe("page");
  });

  it("updates a retained plugin row when its route placement changes", async () => {
    const { sidebar, publishTab } = await fixture();
    const navigate = vi.fn();
    sidebar.onNavigate = navigate;
    let firstRow: HTMLElement | undefined;
    for (const [route, label] of [
      ["workboard", "Workboard"],
      ["worktrees", "Worktrees"],
    ] as const) {
      publishTab({ placement: `route:${route}` });
      await settleLitElement(sidebar);
      const entry = pageEntry(sidebar, dailyKey);
      firstRow ??= entry.row;
      expect(entry.row).toBe(firstRow);
      expect(entry.link.getAttribute("href")).toBe(`/${route}`);
      expect(entry.label.textContent).toBe(label);
      entry.link.click();
      expect(navigate).toHaveBeenLastCalledWith(route, undefined);
    }
  });

  it("updates plugin artwork and labels, handles registry removal and releases subscriptions", async () => {
    const state = await fixture();
    const { sidebar } = state;
    const daily = pageEntry(sidebar, dailyKey);
    state.publishTab({ label: "Weekly work briefing", icon: "circle" });
    await settleLitElement(sidebar);
    const changed = pageEntry(sidebar, dailyKey);
    expectRetained(daily, changed);
    expect(changed.label.textContent).toBe("Weekly work briefing");
    expect(changed.icon.querySelector("circle")).not.toBeNull();
    expect(changed.icon.querySelector("path")).toBeNull();
    const runtime = pageEntry(sidebar, fleetKey);
    runtime.link.click();
    expect(state.openPage).toHaveBeenCalledExactlyOnceWith({ id: "overview" });
    state.registrations.navigation = [];
    state.notifyPlugins();
    await settleLitElement(sidebar);
    expect(runtime.row.isConnected).toBe(false);
    expect(pageRow(sidebar, fleetKey)).toBeNull();
    state.registrations.navigation = [state.fleet];
    state.notifyPlugins();
    await settleLitElement(sidebar);
    expect(pageEntry(sidebar, fleetKey).label.textContent).toBe("OpenClaw Fleet");
    state.provider.remove();
    await settleLitElement(sidebar);
    expect(state.listeners.size).toBe(0);
    expect(daily.row.isConnected).toBe(false);
  });

  it("places plugin destinations that declare a rail slot beside the Sessions avatar", async () => {
    const state = await fixture();
    const { sidebar } = state;
    const railItem = (id: string, label: string, order: number) => ({
      ...state.fleet,
      key: `fleet/${id}` as const,
      value: {
        id,
        label,
        icon: "target",
        page: { id: "overview", params: { view: id } },
        order,
        rail: "sessions" as const,
      },
    });
    state.registrations.navigation = [state.fleet, railItem("b", "B", 2), railItem("a", "A", 1)];
    state.notifyPlugins();
    await settleLitElement(sidebar);
    const views = sidebar.querySelector<HTMLElement>(".sidebar-rail__views")!;
    expect(views).not.toBeNull();
    const order = [
      ...views.querySelectorAll<HTMLElement>("[data-navigation-view],[data-rail-navigation]"),
    ].map((node) => node.dataset.navigationView ?? node.dataset.railNavigation);
    // The ordinary destination ("fleet/overview") declares no rail slot and stays out of the rail.
    // Rail destinations sit above the People button, sorted by order; Pages/Sessions are no longer
    // buttons in this view (Sessions is the avatar above it, Pages lives in the "more" menu).
    expect(order).toEqual(["fleet/a", "fleet/b", "online"]);
    // The Pages list does not repeat the rail destinations, and still lists the ordinary one.
    expect(pageRow(sidebar, "plugin:fleet/a")).toBeNull();
    expect(pageRow(sidebar, "plugin:fleet/b")).toBeNull();
    expect(pageRow(sidebar, fleetKey)).not.toBeNull();
  });

  it("paints only inert public desktop icons before hello and removes them if registration fails", async () => {
    const { sidebar, gateway, plugins, registrations, notifyPlugins } = await fixture("pending");
    const original = { ...productShellPolicy };
    onTestFinished(() => {
      Object.assign(productShellPolicy, original);
      vi.unstubAllGlobals();
    });
    Object.assign(productShellPolicy, resolveProductShellPolicy("Ask Pepio"));
    vi.stubGlobal("webkit", { messageHandlers: { openclawCommands: { postMessage: vi.fn() } } });
    registrations.navigation = [];
    gateway.publish({ phase: "connecting", hello: null });
    notifyPlugins();
    await settleLitElement(sidebar);
    const icons = () =>
      sidebar.querySelectorAll('[data-rail-navigation^="nexus-agent-core/"] button:disabled');
    expect(icons()).toHaveLength(5);
    expect(sidebar.querySelector("[data-rail-navigation] a")).toBeNull();
    plugins.registryStatus = "failed";
    notifyPlugins();
    await settleLitElement(sidebar);
    expect(icons()).toHaveLength(0);
  });

  it("shows only saved root rail items while the account registry starts", async () => {
    const state = await fixture("pending");
    const { sidebar, gateway, plugins } = state;
    const hello = gateway.gateway.snapshot.hello!;
    gateway.publish({ hello: { ...hello, auth: { ...hello.auth!, recoveryScope: "first" } } });
    await settleLitElement(sidebar);
    plugins.registryStatus = "pending";
    state.registrations.navigation = [];
    const saved = {
      key: "fleet/overview",
      pluginId: "fleet",
      id: "overview",
      label: "Fleet",
      icon: "server",
    };
    sidebar.sidebarPluginSnapshot = {
      entries: [],
      plugins: [
        { ...saved, railOrder: 1 },
        { ...saved, pluginId: "nexus-agent-core", id: "work", key: "nexus-agent-core/work" },
        { ...saved, key: "fleet/other" },
      ],
    };
    state.notifyPlugins();
    await settleLitElement(sidebar);
    expect(
      sidebar.querySelector('[data-rail-navigation="fleet/overview"] button:disabled svg'),
    ).toBeTruthy();
    expect(
      sidebar.querySelector('[data-rail-navigation="nexus-agent-core/work"] button:disabled svg'),
    ).toBeTruthy();
    expect(sidebar.querySelector('[data-rail-navigation="fleet/other"]')).toBeNull();
    plugins.registryStatus = "failed";
    state.notifyPlugins();
    await settleLitElement(sidebar);
    expect(sidebar.querySelector('[data-rail-navigation="fleet/overview"]')).toBeNull();
  });

  it("keeps only inert rail icons during same-account recovery and drops them on account switch", async () => {
    const state = await fixture();
    const { sidebar, gateway, plugins } = state;
    const hello = gateway.gateway.snapshot.hello!;
    const account = (recoveryScope: string) => ({
      ...hello,
      auth: { ...hello.auth!, recoveryScope },
    });
    gateway.publish({ hello: account("first") });
    const item = { ...state.fleet, value: { ...state.fleet.value, rail: "sessions" as const } };
    const rail = () => sidebar.querySelector('[data-rail-navigation="fleet/overview"]');
    state.registrations.navigation = [item];
    state.notifyPlugins();
    await settleLitElement(sidebar);
    expect(rail()?.querySelector("a")).toBeTruthy();
    const disconnect = async () => {
      plugins.registryStatus = "pending";
      state.registrations.navigation = [];
      gateway.publish({ phase: "reconnecting" });
      state.notifyPlugins();
      await settleLitElement(sidebar);
    };
    await disconnect();
    expect(rail()?.querySelector("a")).toBeNull();
    expect(rail()?.querySelector("button:disabled svg")).toBeTruthy();
    gateway.publish({ phase: "connected" });
    state.registrations.navigation = [item];
    plugins.registryStatus = "complete";
    state.notifyPlugins();
    await settleLitElement(sidebar);
    expect(rail()?.querySelector("a")).toBeTruthy();
    await disconnect();
    gateway.publish({ phase: "connected", hello: account("second") });
    await settleLitElement(sidebar);
    expect(rail()).toBeNull();
  });

  it.each([
    ["fleet", 1],
    ["nexus-agent-core", 0],
  ] as const)("leaves folding to the route for managed workspaces: %s", async (pluginId, count) => {
    const state = await fixture();
    const { sidebar } = state;
    state.registrations.navigation = [
      {
        ...state.fleet,
        pluginId,
        key: `${pluginId}/work`,
        value: {
          id: "work",
          label: "Work",
          icon: "target",
          page: { id: "overview", params: { view: "work" } },
          order: 1,
          rail: "sessions" as const,
        },
      },
    ];
    state.notifyPlugins();
    await settleLitElement(sidebar);
    const toggle = vi.fn();
    sidebar.onToggleSidebar = toggle;
    const item = sidebar.querySelector<HTMLElement>(`[data-rail-navigation='${pluginId}/work']`)!;
    expect(item).not.toBeNull();
    const link = item.querySelector("a")!;
    link.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    sidebar.navigationCollapsed = false;
    link.click();
    expect(toggle).toHaveBeenCalledTimes(count);
    item.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0, metaKey: true }));
    expect(toggle).toHaveBeenCalledTimes(count);
    sidebar.navigationCollapsed = true;
    item.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
    expect(toggle).toHaveBeenCalledTimes(count);
  });
});
