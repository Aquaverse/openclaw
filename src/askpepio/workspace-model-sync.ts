import { findPersistedAuthProfileCredentialAsync } from "../agents/auth-profiles.js";
import { mutateConfigFile } from "../config/mutate.js";
import type { ConfigFileSnapshot } from "../config/types.openclaw.js";
import {
  activeWorkspaceModelEndpoint,
  captureWorkspaceLogin,
  workspaceCatalogSession,
} from "./browser-login.js";
import { managedModel, offlineWindow } from "./model-window.mjs";

export type WorkspaceModelRefresh = (signal: AbortSignal) => Promise<void>;

// Only discovery of optional model metadata can move past startup. Credential
// admission and cron binding remain owned by the active workspace.
export async function syncWorkspaceModelWindow(
  snapshot: ConfigFileSnapshot,
  log: { warn: (message: string) => void },
  deferRefresh?: (refresh: WorkspaceModelRefresh) => void,
) {
  const target = activeWorkspaceModelEndpoint()?.trim().replace(/\/+$/, "");
  if (!target) {
    return false;
  }
  const providers = snapshot.sourceConfig.models?.providers ?? {};
  for (const [id, provider] of Object.entries(providers)) {
    if (provider.baseUrl?.replace(/\/+$/, "") !== target) {
      continue;
    }
    const model = provider.models?.find(
      (row) =>
        row.id === managedModel && (!row.baseUrl || row.baseUrl.replace(/\/+$/, "") === target),
    );
    if (!model) {
      continue;
    }
    // Account setup saves the concrete profile reference on this connection.
    const profileId = provider.apiKey ?? id + ":manual";
    if (
      typeof profileId !== "string" ||
      snapshot.sourceConfig.auth?.profiles?.[profileId]?.provider !== id
    ) {
      continue;
    }
    const sameLogin = captureWorkspaceLogin();
    const refresh = async (signal?: AbortSignal) => {
      const current = () => !signal?.aborted && sameLogin();
      if (!current()) {
        return false;
      }
      const credential = await findPersistedAuthProfileCredentialAsync({ profileId });
      if (credential?.type !== "api_key" || credential.provider !== id || !credential.key) {
        return false;
      }
      if (!current()) {
        return false;
      }
      const session = workspaceCatalogSession();
      if (!session) {
        return false;
      }
      const { listModels } = await import("./workspace-model-catalog.js");
      const limit = await listModels(session)
        .then((rows) => rows.get(managedModel)?.contextWindow ?? offlineWindow)
        .catch(() => {
          log.warn("AskPepio model metadata unavailable; using the 256k context window.");
          return offlineWindow;
        });
      if (!current() || model.contextWindow === limit) {
        return false;
      }
      await mutateConfigFile({
        baseHash: snapshot.hash,
        afterWrite: signal
          ? { mode: "auto" }
          : { mode: "none", reason: "Gateway startup loads the updated model window" },
        mutate(draft) {
          if (!current()) {
            throw new Error("Workspace login changed");
          }
          const row = draft.models?.providers?.[id]?.models.find(
            (entry) => entry.id === managedModel,
          );
          if (row) {
            row.contextWindow = limit;
          }
        },
      });
      return true;
    };
    if (
      deferRefresh &&
      snapshot.hash &&
      typeof model.contextWindow === "number" &&
      Number.isSafeInteger(model.contextWindow) &&
      model.contextWindow > 0 &&
      model.contextWindow >= (model.maxTokens ?? 0)
    ) {
      deferRefresh(async (signal) => {
        await refresh(signal);
      });
      return false;
    }
    return refresh();
  }
  return false;
}
