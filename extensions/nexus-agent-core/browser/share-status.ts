import type { ControlUiAccessory, ControlUiHost } from "openclaw/plugin-sdk/control-ui";
import { resolveLang, tr, type Lang } from "../src/i18n.js";
import type { Listing } from "./shares-page.ts";

export function needsShareLogin(error: unknown) {
  return error instanceof Error && error.message.includes("Sign in to manage shares");
}
export const SHARES_PAGE = "nexus-shares";

// Invalidate other mounted views without broadcasting account data or public URLs.
const shareChanges = new EventTarget();
export function sharesChanged() {
  shareChanges.dispatchEvent(new Event("change"));
}

function observe(
  host: ControlUiHost,
  sessionKey: string | undefined,
  render: (items: Listing["items"]) => void,
) {
  let generation = 0;
  let loading = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: Listing["items"] = [];
  const display = () => {
    clearTimeout(timer);
    const now = Date.now();
    last = last.filter((item) => !item.expiresAt || Date.parse(item.expiresAt) > now);
    render(last);
    const expiry = Math.min(
      ...last.map((item) => (item.expiresAt ? Date.parse(item.expiresAt) : Infinity)),
    );
    if (Number.isFinite(expiry)) {
      timer = setTimeout(display, Math.min(expiry - now, 2147483647));
    }
  };
  const refresh = async () => {
    const request = ++generation;
    loading = false;
    if (!host.connection.connected || !host.connection.canWrite) {
      last = [];
      display();
      return;
    }
    try {
      loading = true;
      const { items } = await host.request<Listing>(
        "nexus.shares.manage",
        sessionKey ? { action: "session", sessionKey } : { action: "list" },
      );
      if (request !== generation) {
        return;
      }
      last = items;
      display();
    } catch (error) {
      // Keep unexpired badges on network errors only.
      if (request === generation && needsShareLogin(error)) {
        last = [];
        display();
      }
    } finally {
      if (request === generation) {
        loading = false;
      }
    }
  };
  const changed = () => void refresh();
  // Focusing a newly presented window must not duplicate its first list read.
  const focused = () => {
    if (!loading) {
      changed();
    }
  };
  shareChanges.addEventListener("change", changed);
  window.addEventListener("focus", focused);

  let connected = host.connection.connected && host.connection.canWrite;
  const off = host.subscribe(changedConnection);
  function changedConnection() {
    const next = host.connection.connected && host.connection.canWrite;
    if (next !== connected) {
      connected = next;
      changed();
    }
  }
  const stopChat = host.onEvent("chat", (event) => {
    if (
      event &&
      typeof event === "object" &&
      "state" in event &&
      event.state === "final" &&
      (!sessionKey || ("sessionKey" in event && event.sessionKey === sessionKey))
    ) {
      changed();
    }
  });
  changed();
  return () => {
    generation++;
    clearTimeout(timer);
    off();
    stopChat();
    shareChanges.removeEventListener("change", changed);
    window.removeEventListener("focus", focused);
  };
}

export function markSharedFiles(root: HTMLElement, host: ControlUiHost, lang: Lang) {
  const rows = root.querySelectorAll<HTMLElement>('[data-nx-act="file-open"]');
  if (!rows.length) {
    return;
  }
  return observe(host, undefined, (items) => {
    const sources = new Set(items.map((item) => item.source));
    for (const row of rows) {
      const badge = row.querySelector(".nx-shared");
      if (!sources.has("vault:" + row.dataset.nxId)) {
        badge?.remove();
        continue;
      }
      if (!badge) {
        const mark = document.createElement("span");
        mark.className = "nx-shared";
        mark.textContent = tr(lang, "shares.shared");
        mark.style.cssText = "margin-inline-start:8px;color:var(--nx-accent);font-weight:600";
        row.querySelector(".nx-gmeta")?.append(mark);
      }
    }
  });
}

export const mountChatShares: ControlUiAccessory["mount"] = (root, initial) => {
  let key = "";
  let stop: (() => void) | undefined;
  const dispose = () => {
    stop?.();
    stop = undefined;
    root.replaceChildren();
  };
  const update = (ctx: typeof initial) => {
    const {
      host,
      props: { sessionKey },
    } = ctx;
    const lang = resolveLang(host.locale);
    const next = JSON.stringify([ctx.presented, sessionKey, lang]);
    if (next === key) {
      return;
    }
    key = next;
    dispose();
    if (!ctx.presented || !sessionKey) {
      return;
    }
    stop = observe(host, sessionKey, (items) => {
      const expanded = root.querySelector("details")?.open;
      root.replaceChildren();
      const first = items[0];
      if (!first) {
        return;
      }
      const details = document.createElement("details");
      details.open = Boolean(expanded);
      details.style.cssText =
        "font:13px/1.6 system-ui;max-height:180px;overflow:auto;padding:6px 14px;border-radius:10px;background:color-mix(in srgb,currentColor 5%,transparent);margin:4px 12px";
      const summary = document.createElement("summary");
      summary.style.cssText =
        "cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
      summary.textContent = tr(lang, "shares.shared") + " · " + items.length + " · " + first.name;
      details.append(summary);
      const buttonStyle =
        "cursor:pointer;color:inherit;background:transparent;font:inherit;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:8px;padding:3px 10px;white-space:nowrap";
      for (const item of items) {
        const row = document.createElement("div");
        row.style.cssText = "display:flex;align-items:center;gap:10px;padding:5px 0";
        const label = document.createElement("span");
        label.textContent = item.name;
        label.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
        const copy = document.createElement("button");
        copy.type = "button";
        copy.style.cssText = buttonStyle;
        copy.textContent = tr(lang, "shares.copy");
        copy.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(item.url);
            copy.textContent = tr(lang, "shares.copied");
          } catch {
            const input = document.createElement("input");
            input.readOnly = true;
            input.value = item.url;
            input.setAttribute("aria-label", tr(lang, "shares.link"));
            copy.replaceWith(input);
            input.select();
          }
        });
        row.append(label, copy);
        details.append(row);
      }
      const manage = document.createElement("button");
      manage.type = "button";
      manage.style.cssText = buttonStyle;
      manage.textContent = tr(lang, "shares.manage");
      manage.addEventListener("click", () => host.navigation.openPage({ id: SHARES_PAGE }));
      details.append(manage);
      root.append(details);
    });
  };
  initial.signal.addEventListener("abort", dispose, { once: true });
  update(initial);
  return { dispose, update };
};
