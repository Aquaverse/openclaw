import { findPersistedAuthProfileCredentialAsync } from "../agents/auth-profiles.js";
import { mutateConfigFile } from "../config/mutate.js";
import type { ConfigFileSnapshot } from "../config/types.openclaw.js";
import { activeWorkspaceModelEndpoint } from "./browser-login.js";
import { discoverManagedWindow, managedModel, offlineWindow } from "./model-window.mjs";

// Runs after the active workspace has been chosen, before its runtime snapshot and cron start.
export async function syncWorkspaceModelWindow(
  snapshot: ConfigFileSnapshot,
  log: { warn: (message: string) => void },
) {
  const target = activeWorkspaceModelEndpoint()?.trim().replace(/\/+$/, "");
  if (!target) return false;
  const providers = snapshot.sourceConfig.models?.providers ?? {};
  for (const [id, provider] of Object.entries(providers)) {
    if (provider.baseUrl?.replace(/\/+$/, "") !== target) continue;
    const model = provider.models?.find(
      (row) =>
        row.id === managedModel && (!row.baseUrl || row.baseUrl.replace(/\/+$/, "") === target),
    );
    if (!model) continue;
    // Account setup saves the concrete profile reference on this connection.
    const profileId = provider.apiKey ?? id + ":manual";
    if (
      typeof profileId !== "string" ||
      snapshot.sourceConfig.auth?.profiles?.[profileId]?.provider !== id
    )
      continue;
    const credential = await findPersistedAuthProfileCredentialAsync({ profileId });
    if (credential?.type !== "api_key" || credential.provider !== id || !credential.key) continue;
    const limit = await discoverManagedWindow(target, credential.key).catch(() => {
      log.warn("AskPepio model metadata unavailable; using the 256k context window.");
      return offlineWindow;
    });
    if (model.contextWindow === limit) return false;
    await mutateConfigFile({
      baseHash: snapshot.hash,
      afterWrite: { mode: "none", reason: "Gateway startup loads the updated model window" },
      mutate(draft) {
        const row = draft.models?.providers?.[id]?.models.find(
          (entry) => entry.id === managedModel,
        );
        if (row) row.contextWindow = limit;
      },
    });
    return true;
  }
  return false;
}
