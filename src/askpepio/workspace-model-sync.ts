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
  const configured = Object.values(snapshot.sourceConfig.models?.providers ?? {}).some(
    (provider) =>
      provider.baseUrl.replace(/\/+$/, "") !== target &&
      provider.models.some((model) => model.params?.supportsPiiReplace === true),
  );
  if ((!target && !configured) || !snapshot.valid || !snapshot.hash) {
    return false;
  }
  const sameLogin = target ? captureWorkspaceLogin() : () => !activeWorkspaceModelEndpoint();
  const refresh = async (signal?: AbortSignal) => {
    const current = () => !signal?.aborted && sameLogin();
    if (!current()) {
      return false;
    }
    try {
      const { refreshPickerCatalog, refreshConfiguredVision } =
        await import("./workspace-model-catalog.js");
      const result =
        target &&
        (await refreshPickerCatalog(target, current, {
          source: "startup",
          log,
          ...(signal ? { signal } : { snapshot }),
        }));
      const updated =
        configured && current() && (await refreshConfiguredVision(target, current, signal));
      return updated || Boolean(result && result.changed);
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
