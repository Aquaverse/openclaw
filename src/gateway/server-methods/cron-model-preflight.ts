import { tryResolveAmbientOwnerAgentId } from "../../agents/agent-scope-config.js";
import { findModelCatalogEntry } from "../../agents/model-catalog-lookup.js";
import {
  resolveDefaultModelForAgent,
  resolveAllowedModelRef,
  buildConfiguredModelCatalog,
} from "../../agents/model-selection.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { resolveCronJobEffectiveAgentId } from "../../cron/agent-id.js";
import type { CronJobCreate } from "../../cron/types.js";
import type { GatewayRequestContext } from "./shared-types.js";

export async function assertCronModelAvailable(
  context: GatewayRequestContext,
  cfg: OpenClawConfig,
  job: Pick<CronJobCreate, "agentId" | "sessionKey" | "payload">,
) {
  const model = job.payload.kind === "agentTurn" ? job.payload.model?.trim() : undefined;
  if (!model) {
    return;
  }
  const agentId = resolveCronJobEffectiveAgentId(
    job,
    context.cron.getDefaultAgentId() ?? tryResolveAmbientOwnerAgentId(cfg),
  );
  const defaultModel = resolveDefaultModelForAgent({ cfg, agentId });
  const matches = (catalog: ReturnType<typeof buildConfiguredModelCatalog>) => {
    const resolved = resolveAllowedModelRef({
      cfg,
      agentId,
      raw: model,
      catalog,
      defaultModel,
      defaultProvider: defaultModel.provider,
    });
    return (
      !("error" in resolved) &&
      findModelCatalogEntry(catalog, {
        provider: resolved.ref.provider,
        modelId: resolved.ref.model,
      })
    );
  };
  if (
    matches(buildConfiguredModelCatalog({ cfg })) ||
    matches(await context.loadGatewayModelCatalog({ agentId, readOnly: true }))
  ) {
    return;
  }
  throw new TypeError(
    `Scheduled model unavailable: ${model}. Select a model listed for this agent before saving.`,
  );
}
