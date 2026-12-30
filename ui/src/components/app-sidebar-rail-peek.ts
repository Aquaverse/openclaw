import { parseSidebarEntry, sidebarSectionForRoute } from "../app-navigation.ts";
import { isMobileNavLayout } from "../app/mobile-nav-layout.ts";
import { observeDesktopRail } from "../app/native-gateway-recovery.ts";
import { listen } from "../lib/reactive/listener.ts";
import type { AppSidebarRenderHost } from "./app-sidebar-render.tsx";

const PEEK_DELAY_MS = 300;

/**
 * With the sidebar closed, resting the pointer on a rail item that has a section shows that
 * section's sidebar floating beside the rail without changing the page. Leaving the sidebar
 * or choosing a link in it puts the previous view back; opening the sidebar keeps the section.
 */
export function attachRailPeek(host: AppSidebarRenderHost, rail: HTMLElement): () => void {
  // The rail is not attached yet when its ref runs; bind the sidebar on first hover.
  let sidebar: Element | null = null;
  const removeListeners: Array<() => void> = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let previous: AppSidebarRenderHost["navigationView"] | undefined;
  const end = (restore: boolean) => {
    clearTimeout(timer);
    if (previous === undefined) {
      return;
    }
    sidebar?.removeAttribute("data-peek");
    if (restore) {
      host.navigationView = previous;
    }
    previous = undefined;
    host.invalidate();
  };
  const sectionAt = (target: EventTarget | null) => {
    const item =
      target instanceof Element
        ? target.closest("[data-navigation-view], [data-sidebar-entry], [data-rail-navigation]")
        : null;
    if (item?.hasAttribute("data-rail-navigation")) {
      end(true);
      return undefined;
    }
    const view = item?.getAttribute("data-navigation-view");
    if (view === "sessions" || view === "online") {
      return view;
    }
    const entry = parseSidebarEntry(item?.getAttribute("data-sidebar-entry"));
    const section = entry?.type === "route" ? sidebarSectionForRoute(entry.route) : undefined;
    if (entry && !section) {
      end(true);
    }
    return section;
  };
  const over = (event: PointerEvent) => {
    if (!sidebar) {
      sidebar = rail.closest("openclaw-app-sidebar");
      if (sidebar) {
        removeListeners.push(
          listen(sidebar, "pointerleave", leave),
          listen(sidebar, "click", click),
        );
      }
    }
    clearTimeout(timer);
    const section = sectionAt(event.target);
    if (
      !section ||
      event.pointerType === "touch" ||
      !host.navigationCollapsed ||
      host.onExitSettings ||
      isMobileNavLayout()
    ) {
      return;
    }
    const show = () => {
      previous ??= host.navigationView;
      host.navigationView = section;
      sidebar?.setAttribute("data-peek", "");
      host.invalidate();
    };
    // Moving between section items while peeking switches at once.
    if (previous === undefined) {
      timer = setTimeout(show, PEEK_DELAY_MS);
    } else {
      show();
    }
  };
  function leave() {
    end(true);
  }
  function click(event: Event) {
    if (previous === undefined) {
      clearTimeout(timer);
    } else if (!host.navigationCollapsed) {
      end(false);
    } else if (
      event.composedPath().some((target) => target instanceof Element && target.matches("a[href]"))
    ) {
      end(true);
    }
  }
  removeListeners.push(listen(rail, "pointerover", over));
  const stopTiming = observeDesktopRail(window, rail);
  if (stopTiming) {
    removeListeners.push(stopTiming);
  }
  return () => {
    clearTimeout(timer);
    sidebar?.removeAttribute("data-peek");
    for (const remove of removeListeners) {
      remove();
    }
  };
}
