import type { ConfigFileSnapshot } from "../config/types.openclaw.js";
import { activeWorkspaceModelEndpoint, captureWorkspaceLogin } from "./browser-login.js";

export type WorkspaceModelRefresh = (signal: AbortSignal) => Promise<void>;

// Only discovery of the model catalog can move past startup. Credential
// admission and cron binding remain owned by the active workspace.
export async function syncWorkspaceModelWindow(
  snapshot: ConfigFileSnapshot,
  log: { warn: (message: string) => void },
  deferRefresh?: (refresh: WorkspaceModelRefresh) => void,
) {
  const target = activeWorkspaceModelEndpoint()?.trim().replace(/\/+$/, "");
  if (!target || !snapshot.valid || !snapshot.hash) {
    return false;
  }
  const sameLogin = captureWorkspaceLogin();
  const refresh = async (signal?: AbortSignal) => {
    const current = () => !signal?.aborted && sameLogin();
    if (!current()) {
      return false;
    }
    try {
      const { refreshPickerCatalog } = await import("./workspace-model-catalog.js");
      const result = await refreshPickerCatalog(target, current, {
        source: "startup",
        log,
        ...(signal ? { signal } : { snapshot }),
      });
      return result?.changed ?? false;
    } catch {
      if (current()) {
        log.warn(
          "AskPepio model discovery failed; retaining the current catalog and context windows.",
        );
      }
      return false;
    }
  };
  if (deferRefresh) {
    deferRefresh(async (signal) => {
      await refresh(signal);
    });
    return false;
  }
  return refresh();
}
