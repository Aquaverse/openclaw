import { sha256Hex } from "@openclaw/normalization-core/node-crypto";
import {
  findConfiguredProviderModel,
  resolveMergedModelProviderConfig,
} from "../config/model-provider-config.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { canonicalizeProviderModelId } from "./provider-model-route.js";

/** Installer-authored route capability; session preference alone never enables transport metadata. */
export function modelSupportsPiiReplace(params: {
  config: OpenClawConfig;
  provider: string;
  model: string;
}): boolean {
  const providerConfig = resolveMergedModelProviderConfig(params.config, params.provider);
  const model = findConfiguredProviderModel(
    providerConfig,
    params.provider,
    params.model,
    (modelId) => canonicalizeProviderModelId(params.provider, modelId),
  );
  return model?.params?.supportsPiiReplace === true;
}

export function resolvePiiReplaceRequestMetadata(params: {
  config: OpenClawConfig;
  provider: string;
  model: string;
  sessionId: string;
  piiReplace: boolean | undefined;
}): Record<string, unknown> | undefined {
  if (!modelSupportsPiiReplace(params)) {
    return undefined;
  }
  // The gateway may enforce PII even without an explicit user preference.
  // Derive its cache scope from the admitted session, never the channel key or run ID.
  const sessionId = params.sessionId.trim();
  if (!sessionId && params.piiReplace === undefined) {
    return undefined;
  }
  return {
    ...(sessionId ? { session_id: sha256Hex(`openclaw:pii:${sessionId}`) } : {}),
    ...(params.piiReplace !== undefined ? { pii_replace: params.piiReplace } : {}),
  };
}
