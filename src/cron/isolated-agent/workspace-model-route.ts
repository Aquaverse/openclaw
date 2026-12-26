import { resolveAgentModelPrimaryValue } from "../../config/model-input.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import type { CronStoredJob } from "../types.js";
// Never carry an obsolete model pin or another provider's fallbacks into a managed run.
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
  const primary = resolveAgentModelPrimaryValue(cfg.agents?.defaults?.model);
  const refs = provider.models
    .filter(
      (m) =>
        (!m.baseUrl || m.baseUrl.replace(/\/+$/, "") === target) &&
        !m.id.includes("@") &&
        (!m.input || m.input.includes("text")),
    )
    .map((m) => id + "/" + m.id);
  const pinned = job.payload.model?.trim();
  const first =
    pinned && refs.includes(pinned)
      ? pinned
      : primary && refs.includes(primary)
        ? primary
        : refs[0];
  return first ? [first, ...refs.filter((ref) => ref !== first)] : [];
}
