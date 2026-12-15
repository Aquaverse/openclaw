import { afterEach, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.ts";
import {
  mountRoster,
  settleRoster,
} from "../test-helpers/app-sidebar-cases/roster.test-support.ts";
import { setupSidebarTest } from "../test-helpers/app-sidebar-setup.ts";
import "../test-helpers/load-styles.ts";
import "./app-sidebar.tsx";

vi.mock("../product-branding.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../product-branding.ts")>()),
  productDisplayName: "Ask Pepio",
}));

setupSidebarTest();

afterEach(async () => {
  await i18n.setLocale("en");
});

it.each([
  ["en", "Main session"],
  ["zh-CN", "主会话"],
] as const)("offers one return to the main conversation in %s", async (locale, label) => {
  await i18n.setLocale(locale);
  await i18n.prepareLocale();
  const key = "agent:main:main";
  const next = "agent:main:next";
  const { sidebar } = await mountRoster(undefined, [
    {
      key,
      kind: "direct",
      agentId: "main",
      parentSessionKey: key,
      lastMessagePreview: "Earlier conversation",
      updatedAt: 1,
    },
    { key: next, kind: "direct", agentId: "main", label: "New conversation", updatedAt: 2 },
  ]);
  sidebar.sessionKey = next;
  await settleRoster(sidebar);
  const rows = sidebar.querySelectorAll<HTMLElement>(
    `.sidebar-recent-session[data-session-key="${key}"]`,
  );
  expect(rows).toHaveLength(1);
  const navigate = vi.fn();
  sidebar.onNavigate = navigate;
  rows[0]!.querySelector<HTMLAnchorElement>("a")!.click();
  expect(navigate).toHaveBeenCalledWith(
    "chat",
    expect.objectContaining({ pathname: "/chat/main" }),
  );
  expect(sidebar.querySelector(".sidebar-footer-bar__home")).toBeNull();
  expect(rows[0]!.textContent).toContain(label);
  expect(sidebar.querySelector(`[data-session-key="${next}"]`)).not.toBeNull();
});

it("omits an initialized main session without chat history", async () => {
  const { sidebar } = await mountRoster(undefined, [
    { key: "agent:main:main", kind: "direct", agentId: "main", label: "Home", updatedAt: 1 },
  ]);
  expect(
    sidebar.querySelector('.sidebar-recent-session[data-session-key="agent:main:main"]'),
  ).toBeNull();
});
