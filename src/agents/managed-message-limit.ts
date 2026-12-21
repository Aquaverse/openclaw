import type { OpenClawConfig } from "../config/types.openclaw.js";
import { modelSupportsPiiReplace } from "./pii-replace.js";

// Match the managed vLLM payload guard. Leave headroom for tools and
// instructions before the endpoint's 512-message hard limit.
export function managedMessageThreshold({
  config,
  provider,
  model,
}: {
  config?: OpenClawConfig;
  provider: string;
  model: { api: string; id: string };
}): number | undefined {
  return !config?.agents?.defaults?.compaction?.provider &&
    provider === "vllm" &&
    model.api === "openai-completions" &&
    modelSupportsPiiReplace({ config: config ?? {}, provider, model: model.id })
    ? 450
    : undefined;
}
