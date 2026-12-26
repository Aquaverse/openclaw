import { describe, expect, test } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { resolveAgentConfig, resolveNativeModelPrimary } from "./agent-scope-config.js";
import { resolveConfiguredModelRef } from "./model-selection-shared.js";
import { resolveSessionModelIdentityRef, resolveSessionModelRef } from "./session-model-ref.js";
import { makeConfiguredModel } from "./test-helpers/provider-model-fixture.js";

function modelConfig(primary: string, models?: Record<string, object>): OpenClawConfig {
  return {
    agents: {
      defaults: { model: { primary }, ...(models ? { models } : {}) },
      entries: { main: {} },
    },
  } as OpenClawConfig;
}

describe("resolveSessionModelRef", () => {
  const runtime = { modelProvider: "openai", model: "gpt-5.4" };
  test.each([
    [
      "complete override",
      { providerOverride: "openrouter", modelOverride: "moonshotai/kimi-k2.5" },
      "main",
      "openrouter",
      "moonshotai/kimi-k2.5",
    ],
    ["current default", {}, "main", "anthropic", "claude-opus-4-6"],
    [
      "current default over an inherited snapshot",
      {
        providerOverride: "openrouter",
        modelOverride: "moonshotai/kimi-k2.5",
        modelOverrideSource: "default",
      },
      "main",
      "anthropic",
      "claude-opus-4-6",
    ],
    ["legacy runtime identity", {}, undefined, "openai", "gpt-5.4"],
    [
      "model-only override",
      { modelOverride: "claude-haiku-4-5" },
      "main",
      "anthropic",
      "claude-haiku-4-5",
    ],
  ] as const)("selects %s", (_name, override, agentId, provider, model) => {
    const cfg = modelConfig("anthropic/claude-opus-4-6");
    expect(resolveSessionModelRef(cfg, { ...runtime, ...override }, agentId)).toEqual({
      provider,
      model,
    });
  });
});

describe("resolveSessionModelIdentityRef", () => {
  test("keeps provider unknown when configured provider catalog matches are ambiguous", () => {
    const cfg = modelConfig("google-gemini-cli/gemini-3.1-pro-preview");
    cfg.models = {
      providers: {
        "qwen-dashscope": {
          models: [{ id: "qwen-max" }],
        },
        qwen: {
          models: [{ id: "qwen-max" }],
        },
      },
    } as unknown as OpenClawConfig["models"];

    expect(
      resolveSessionModelIdentityRef(cfg, {
        model: "qwen-max",
      }),
    ).toEqual({ model: "qwen-max" });
  });

  test.each([false, true])(
    "resolves slash-prefixed identity with wrapper allowlist: %s",
    (wrapped) => {
      const model = "anthropic/claude-sonnet-4-6";
      const cfg = modelConfig(
        "google-gemini-cli/gemini-3.1-pro-preview",
        wrapped ? { [`vercel-ai-gateway/${model}`]: {} } : undefined,
      );
      expect(resolveSessionModelIdentityRef(cfg, { model })).toEqual(
        wrapped
          ? { provider: "vercel-ai-gateway", model }
          : { provider: "anthropic", model: "claude-sonnet-4-6" },
      );
    },
  );
});

test("uses the current workspace default for withdrawn agent pins without rewriting preferences", () => {
  const model = (id: string) => makeConfiguredModel({ id, params: { supportsPiiReplace: true } });
  const models = [model("team/current"), model("other")];
  const cfg: OpenClawConfig = {
    agents: {
      defaults: {
        model: { primary: "vllm/team/current" },
        models: { "vllm/team/current": {}, "vllm/other": {} },
      },
      entries: {
        main: { model: "vllm/old" },
        worker: { model: { primary: "vllm/old", fallbacks: ["vllm/other"] } },
        valid: { model: "vllm/other" },
        external: { model: "custom/old" },
        pinned: { model: "vllm/old@vllm:personal" },
      },
    },
    auth: { profiles: { "vllm:manual": { provider: "vllm", mode: "api_key" } } },
    models: {
      providers: {
        vllm: { baseUrl: "https://models.example.test/v1", apiKey: "vllm:manual", models },
      },
    },
  };
  const expected = { provider: "vllm", model: "team/current" };
  expect(
    resolveConfiguredModelRef({
      cfg,
      agentId: "main",
      defaultProvider: "custom",
      defaultModel: "unused",
    }),
  ).toEqual(expected);
  expect(resolveNativeModelPrimary(cfg, "main")).toBe("vllm/team/current");
  expect(resolveSessionModelRef(cfg, undefined, "main")).toEqual(expected);
  expect(
    resolveSessionModelRef(cfg, { providerOverride: "vllm", modelOverride: "old" }, "main"),
  ).toEqual(expected);
  expect(resolveAgentConfig(cfg, "worker")?.model).toEqual({
    primary: "vllm/team/current",
    fallbacks: ["vllm/other"],
  });
  expect(resolveNativeModelPrimary(cfg, "valid")).toBe("vllm/other");
  expect(resolveNativeModelPrimary(cfg, "external")).toBe("custom/old");
  expect(resolveNativeModelPrimary(cfg, "pinned")).toBe("vllm/old@vllm:personal");
  expect(cfg.agents?.entries?.main?.model).toBe("vllm/old");
  models.pop();
  expect(resolveNativeModelPrimary(cfg, "main")).toBe("vllm/old");
});
