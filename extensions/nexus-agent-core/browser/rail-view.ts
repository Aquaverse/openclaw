import type { ControlUiView } from "openclaw/plugin-sdk/control-ui";

export const NEXUS_RAIL_PAGE_ID = "nexus-rail";
export const NEXUS_CONNECTIONS_PAGE_ID = "nexus-connections";

// Share the factory result only within this activation (it owns the user's filters).
// Each mount retains its own route and can be retired while the chunk is in flight.
export function lazyRailView(load: () => Promise<ControlUiView>): ControlUiView {
  let view: Promise<ControlUiView> | undefined;
  return (container, initial) => {
    let context = initial;
    let mounted: ReturnType<ControlUiView>;
    let disposed = false;
    let focus = false;
    view ??= load().catch((error: unknown) => {
      view = undefined;
      throw error;
    });
    void view
      .then((mount) => {
        if (disposed || context.signal.aborted) {
          return;
        }
        mounted = mount(container, context);
        if (focus) {
          mounted?.focus?.();
        }
      })
      .catch((error: unknown) => {
        if (!disposed && !context.signal.aborted) {
          context.reportError?.(error);
        }
      });
    return {
      update(next) {
        context = next;
        mounted?.update?.(next);
      },
      focus() {
        focus = true;
        mounted?.focus?.();
      },
      dispose() {
        disposed = true;
        mounted?.dispose?.();
      },
    };
  };
}
