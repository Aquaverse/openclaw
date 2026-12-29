import type { OpenClawConfig } from "../../config/types.openclaw.js";
import type { CronStoredJob } from "../types.js";
// Only a live managed endpoint and its matching recorded account can select this route.
// Credential authorization remains with prepareCronRunInference, including rotated keys.
export function workspaceCronModels(
  cfg: OpenClawConfig,
  job: Pick<CronStoredJob, "payload" | "inferenceBinding" | "runtimeAuthority">,
  endpoint?: string,
) {
  const binding = job.inferenceBinding;
  if (
    !endpoint ||
    !binding ||
    job.runtimeAuthority ||
    job.payload.kind !== "agentTurn" ||
    binding.authRequirement !== "api-key" ||
    binding.profileId !== binding.provider + ":manual"
  ) {
    return undefined;
  }
  const id = binding.provider;
  const provider = cfg.models?.providers?.[id];
  const target = endpoint.replace(/\/+$/, "");
  if (
    !provider ||
    provider.baseUrl.replace(/\/+$/, "") !== target ||
    (provider.apiKey ?? id + ":manual") !== binding.profileId
  ) {
    return undefined;
  }
  // The virtual-key response is ordered. Neither a chat selection nor a legacy
  // job pin should reorder it. Never infer a credential from the global catalog.
  const refs = new Set<string>();
  for (const row of provider.models) {
    if (
      row.id &&
      !row.id.includes("@") &&
      (!row.input || row.input.includes("text")) &&
      (!row.baseUrl || row.baseUrl.replace(/\/+$/, "") === target)
    ) {
      refs.add(id + "/" + row.id);
    }
  }
  const profiles = Object.entries(cfg.auth?.profiles ?? {});
  for (const ref of Object.keys(cfg.agents?.defaults?.models ?? {})) {
    const slash = ref.indexOf("/");
    if (slash < 1 || ref.includes("@") || ref.includes("*")) {
      continue;
    }
    const name = ref.slice(0, slash);
    const model = ref.slice(slash + 1);
    if (name === id || !model) {
      continue;
    }
    const custom = cfg.models?.providers?.[name];
    if (custom) {
      const row = custom.models.find((entry) => entry.id === model);
      if (
        !row ||
        (row.input && !row.input.includes("text")) ||
        custom.params?.askpepioAccount === true ||
        (row.baseUrl || custom.baseUrl).replace(/\/+$/, "") === target
      ) {
        continue;
      }
    }
    // Only explicit picker entries with configured authentication. A reference
    // to a deleted manual profile is not an API key.
    const key = custom?.apiKey;
    if (
      profiles.some(
        ([profile, auth]) =>
          auth.provider === name && (key !== name + ":manual" || profile === key),
      ) ||
      (key && key !== name + ":manual")
    ) {
      refs.add(ref);
    }
  }
  return [...refs];
}
