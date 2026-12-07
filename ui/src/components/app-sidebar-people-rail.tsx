import type { JSX } from "@solidjs/web";
import { isMobileNavLayout } from "../app/mobile-nav-layout.ts";
import { elementRef } from "../lib/reactive/element-ref.ts";
import { t } from "../lib/reactive/i18n.ts";
import { sidebarCollapsedByChoice, type AppSidebarRenderHost } from "./app-sidebar-render.tsx";
import { Icon } from "./solid/icon.tsx";

export function SidebarPeopleRailButton(props: {
  host: AppSidebarRenderHost;
  pressed: () => boolean;
}): JSX.Element {
  return (
    <openclaw-tooltip prop:content={t("presence.peopleTitle")}>
      <button
        ref={[
          elementRef((element: HTMLButtonElement) => {
            props.host.navigationViewElements.set("online", element);
            return () => {
              if (props.host.navigationViewElements.get("online") === element) {
                props.host.navigationViewElements.delete("online");
              }
            };
          }),
        ]}
        type="button"
        class="sidebar-rail__button"
        data-navigation-view="online"
        aria-label={t("presence.peopleTitle")}
        aria-pressed={props.pressed() ? "true" : "false"}
        onClick={() => {
          props.host.navigationView = "online";
          if (props.host.onExitSettings) {
            props.host.onExitSettings();
          } else if (!isMobileNavLayout() && sidebarCollapsedByChoice(props.host)) {
            props.host.onToggleSidebar?.();
          }
          if (!isMobileNavLayout()) {
            props.host.onNavigate?.("activity");
          }
          props.host.invalidate();
        }}
      >
        <Icon name="users" filled={props.pressed()} />
      </button>
    </openclaw-tooltip>
  );
}
