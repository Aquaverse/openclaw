import type { OpenClawConfig } from "../config/types.openclaw.js";

// Workspace discovery commits the manual provider and its picker together. Never
// infer withdrawal from an empty, partial or still-loading runtime catalog.
export function workspaceModelIds(cfg: OpenClawConfig, provider: string) {
  const profile = provider + ":manual";
  const config = cfg.models?.providers?.[provider];
  const picker = cfg.agents?.defaults?.models;
  if (
    !config?.baseUrl ||
    !Array.isArray(config.models) ||
    (!config.models.length && config.params?.askpepioAccount !== true) ||
    !picker ||
    (config.apiKey ?? profile) !== profile ||
    cfg.auth?.profiles?.[profile]?.provider !== provider ||
    !config.models.every(
      (row) =>
        row.params?.supportsPiiReplace === true &&
        !row.id.includes("*") &&
        Object.hasOwn(picker, provider + "/" + row.id) &&
        (!row.baseUrl || row.baseUrl.replace(/\/+$/, "") === config.baseUrl.replace(/\/+$/, "")),
    )
  ) {
    return undefined;
  }
  const ids = new Set(config.models.map((row) => row.id));
  const prefix = provider + "/";
  return Object.keys(picker).filter((ref) => ref.startsWith(prefix)).length === ids.size
    ? ids
    : undefined;
}

export function withdrawnWorkspaceModel(
  cfg: OpenClawConfig,
  selection: { provider?: string; model: string },
  primary: { provider: string; model: string },
) {
  if (
    (selection.provider ?? primary.provider) !== primary.provider ||
    selection.model === primary.model
  ) {
    return false;
  }
  const ids = workspaceModelIds(cfg, primary.provider);
  return Boolean(ids?.has(primary.model) && !ids.has(selection.model));
}
