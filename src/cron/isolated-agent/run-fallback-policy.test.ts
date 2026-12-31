import { expect, it, vi } from "vitest";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { createPluginMetadataSnapshotFixture } from "../../plugins/plugin-metadata.test-support.js";
import type { CronJob, CronStoredJob } from "../types.js";
import { resolveCronModelSelection } from "./model-selection.js";
import { createCronAttemptGuard } from "./run-attempt-guard.js";
import {
  createCronModelTrace,
  prepareCronModelResolveInput,
  resolveCronFallbacksOverride,
  resolveCronPreflightCandidates,
} from "./run-fallback-policy.js";
import { workspaceCronModels } from "./workspace-model-route.js";

vi.mock("../../askpepio/browser-login.js", () => ({
  activeWorkspaceModelEndpoint: () => "https://models.example.com/v1",
}));
it("blocks replay after a mail tool starts even when its reply is lost", () => {
  const guard = createCronAttemptGuard("agent:main:cron:fixture", vi.fn());
  guard.begin();
  expect(guard.hasCommittedSideEffect()).toBe(false);
  guard.note({
    stream: "tool",
    data: { phase: "start", name: "send_email" },
  });
  expect(guard.hasCommittedSideEffect()).toBe(true);
});
it.each([undefined, "cron", "event"] as const)(
  "classifies model routing as %s only from the trusted caller, not the hook session key",
  async (trigger) => {
    const { modelResolve } = await prepareCronModelResolveInput({
      cwd: "/tmp/event-model-routing",
      prompt: "Synthetic immediate event",
      cronSession: { sessionEntry: {} },
      job: { id: "caller-classification" },
      trigger,
      runSessionKey: "agent:main:hook:caller-classification",
      resolvedDelivery: {},
      messageChannel: undefined,
    });

    expect(modelResolve.context?.trigger).toBe(trigger ?? "cron");
  },
);

function makeJob(
  payload: Partial<Extract<CronJob["payload"], { kind: "agentTurn" }>> = {},
): CronJob {
  return {
    id: "cron-fallback-policy",
    name: "Cron fallback policy",
    schedule: { kind: "cron", expr: "0 9 * * *", tz: "UTC" },
    sessionTarget: "isolated",
    payload: { kind: "agentTurn", message: "summarize", ...payload },
    state: {},
  } as CronJob;
}

function subagentConfig(
  model: { primary?: string; fallbacks: string[] },
  options: { agentPrimary?: boolean; defaultFallbacks?: string[] } = {},
): OpenClawConfig {
  return {
    agents: {
      defaults: {
        ...(!options.agentPrimary ? makeConfig(options.defaultFallbacks).agents?.defaults : {}),
        subagents: { model },
      },
      ...(options.agentPrimary
        ? { entries: { research: { model: { primary: "anthropic/claude-opus-4-6" } } } }
        : {}),
    },
  };
}

function makeConfig(
  fallbacks?: string[],
  primary = "anthropic/claude-opus-4-6",
  agentModel?: string,
): OpenClawConfig {
  return {
    agents: {
      defaults: {
        model: {
          primary,
          ...(fallbacks !== undefined ? { fallbacks } : {}),
        },
      },
      ...(agentModel ? { entries: { main: { model: agentModel } } } : {}),
    },
  };
}

type FallbackCase = [
  name: string,
  cfg: OpenClawConfig,
  options: Partial<Omit<Parameters<typeof resolveCronFallbacksOverride>[0], "cfg">>,
  expected: string[] | undefined,
];
it.each<FallbackCase>([
  [
    "managed session uses the next workspace model instead of a stale payload fallback",
    makeConfig(),
    { job: makeJob({ fallbacks: ["other/stale"] }), workspaceFallbacks: ["vllm/openai/next"] },
    ["vllm/openai/next"],
  ],
  [
    "strict payload model",
    makeConfig(),
    { job: makeJob({ model: "google/gemini-2.0-flash" }) },
    [],
  ],
  [
    "explicit payload fallbacks",
    makeConfig(["openai/gpt-5.4"]),
    { job: makeJob({ model: "google/gemini-2.0-flash", fallbacks: [] }) },
    [],
  ],
  [
    "selected subagent",
    subagentConfig(
      { primary: "kimi/kimi-code", fallbacks: ["openai/gpt-5.2"] },
      { agentPrimary: true },
    ),
    { agentId: "research", useSubagentFallbacks: true },
    ["openai/gpt-5.2"],
  ],
  [
    "subagent without primary",
    subagentConfig({ fallbacks: ["openai/gpt-5.2"] }, { agentPrimary: true }),
    {
      agentId: "research",
      useSubagentFallbacks: true,
    },
    [],
  ],
  [
    "empty subagent fallbacks",
    subagentConfig(
      { primary: "kimi/kimi-code", fallbacks: [] },
      { defaultFallbacks: ["openai/gpt-5.4"] },
    ),
    { useSubagentFallbacks: true },
    [],
  ],
  [
    "unselected subagent",
    subagentConfig({ primary: "kimi/kimi-code", fallbacks: ["openai/gpt-5.2"] }),
    {
      useSubagentFallbacks: false,
    },
    undefined,
  ],
  [
    "string agent model",
    makeConfig(
      ["deepseek/deepseek-v4-flash", "moonshot/kimi-k2.6"],
      "deepseek/deepseek-v4-pro",
      "deepseek/deepseek-v4-pro",
    ),
    { inheritDefaultFallbacksForAgentStringModel: true },
    ["deepseek/deepseek-v4-flash", "moonshot/kimi-k2.6"],
  ],
  [
    "user session selection",
    makeConfig(["fallback/model-b"]),
    { sessionModelOverrideSource: "user" },
    [],
  ],
  [
    "automatic session selection",
    makeConfig(["fallback/model-b"]),
    { sessionModelOverrideSource: "auto" },
    undefined,
  ],
  [
    "user session selection under a payload model",
    makeConfig(["fallback/model-b"]),
    { job: makeJob({ model: "jobmodel/model-d" }), sessionModelOverrideSource: "user" },
    ["fallback/model-b"],
  ],
  [
    "user session selection with explicit payload fallbacks",
    makeConfig(["fallback/model-b"]),
    {
      job: makeJob({ fallbacks: ["jobfallback/model-c"] }),
      sessionModelOverrideSource: "user",
    },
    ["jobfallback/model-c"],
  ],
])("resolves %s fallback policy", (_name, cfg, options, expected) => {
  expect(
    resolveCronFallbacksOverride({ cfg, agentId: "main", job: makeJob(), ...options }),
  ).toStrictEqual(expected);
});

it.each([
  ["payload fallbacks are explicitly empty", { job: makeJob({ fallbacks: [] }) }],
  ["a user session selection is pinned", { job: makeJob(), sessionModelOverrideSource: "user" }],
] as const)("keeps cron preflight strict when %s", (_name, options) => {
  expect(
    resolveCronPreflightCandidates({
      cfg: makeConfig(["openai/gpt-5.4"]),
      agentId: "main",
      provider: "ollama",
      model: "qwen3:32b",
      ...options,
    }),
  ).toStrictEqual([
    {
      provider: "ollama",
      model: "qwen3:32b",
      routeOrigin: "requested",
      routeResolution: "resolved",
    },
  ]);
});

it("plans the full configured candidate chain for cron preflight", () => {
  expect(
    resolveCronPreflightCandidates({
      cfg: makeConfig(
        ["openrouter/nvidia/nemotron-3-super-120b-a12b:free", "openai/gpt-5.4"],
        "ollama/qwen3:32b",
      ),
      agentId: "main",
      provider: "ollama",
      model: "qwen3:32b",
      job: makeJob(),
    }),
  ).toEqual([
    {
      provider: "ollama",
      model: "qwen3:32b",
      routeOrigin: "requested",
      routeResolution: "resolved",
    },
    {
      provider: "openrouter",
      model: "nvidia/nemotron-3-super-120b-a12b:free",
      routeOrigin: "configured-fallback",
      routeResolution: "resolved",
    },
    {
      provider: "openai",
      model: "gpt-5.4",
      routeOrigin: "configured-fallback",
      routeResolution: "resolved",
    },
  ]);
});

it("keeps skipped candidates separate from failed requests and respects runtime identity", () => {
  const primary = { provider: "managed", model: "first" };
  const trace = createCronModelTrace(
    { ...primary, workspaceFallbacks: ["other/cold", "cli/last"] },
    primary,
    (result) => result,
  );
  trace.onModelPhase?.(primary, { phase: "model_call_started" });
  trace.onFallbackStep?.({
    fallbackStepType: "fallback_step",
    fallbackStepFromModel: "managed/first",
    fallbackStepToModel: "other/cold",
    fallbackStepFromFailureReason: "timeout",
    fallbackStepFinalOutcome: "next_fallback",
  });
  trace.onFallbackStep?.({
    fallbackStepType: "fallback_step",
    fallbackStepFromModel: "other/cold",
    fallbackStepToModel: "cli/last",
    fallbackStepFromFailureReason: "auth",
    fallbackStepFinalOutcome: "next_fallback",
  });
  trace.onModelPhase?.(
    { provider: "cli", model: "last" },
    {
      phase: "model_call_started",
      provider: "cli",
      model: "runtime",
    },
  );
  trace.onModelPhase?.(primary, { phase: "process_spawned" });
  const result = trace.withRunSession({ status: "error", ...primary });
  expect(result).toMatchObject({ provider: "cli", model: "runtime" });
  expect(result.diagnostics?.entries.map((entry) => entry.message)).toEqual([
    "managed/first (timeout) → other/cold.",
    "Skipped other/cold (auth) → cli/last.",
    "cli/last routed to cli/runtime.",
  ]);
  expect(trace.withRunSession({ status: "error", provider: "cli", model: "terminal" }).model).toBe(
    "terminal",
  );
});

it("explains rate-limit reordering even if only the winning step is reported", () => {
  const primary = { provider: "managed", model: "first" };
  const trace = createCronModelTrace(
    { ...primary, workspaceFallbacks: ["managed/next"] },
    primary,
    (result) => result,
  );
  trace.onFallbackStep?.({
    fallbackStepType: "fallback_step",
    fallbackStepFromModel: "managed/first",
    fallbackStepToModel: "managed/next",
    fallbackStepFromFailureReason: "rate_limit",
    fallbackStepFinalOutcome: "succeeded",
  });
  expect(trace.withRunSession({ status: "ok" }).diagnostics?.summary).toContain("rate_limit");
});

it("prioritizes the job and client default within permitted workspace and custom models", async () => {
  const job: CronStoredJob = makeJob({ model: "vllm/removed" });
  job.inferenceBinding = {
    version: 1,
    provider: "vllm",
    profileId: "vllm:manual",
    authorizationId: "fixture",
    authRequirement: "api-key",
    source: "auto",
  };
  const endpoint = "https://models.example.com/v1";
  const cfg: OpenClawConfig = {
    ...makeConfig(["other/foreign"], "vllm/current"),
    models: {
      providers: {
        vllm: {
          baseUrl: endpoint,
          apiKey: "vllm:manual",
          models: ["current", "second", "third"].map((id) => ({
            id,
            name: id,
            input: ["text"],
            reasoning: false,
            maxTokens: 1024,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          })),
        },
      },
    },
  };
  const select = () =>
    resolveCronModelSelection({
      cfg,
      job,
      sessionEntry: {},
      isGmailHook: false,
      agentDir: "/tmp/fixture",
      workspaceDir: "/tmp/fixture",
      owner: {
        agentId: "main",
        agentDir: "/tmp/fixture",
        workspaceDir: "/tmp/fixture",
        config: cfg,
        modelCatalog: {
          entries: [
            ...["current", "second", "third"].map((id) => ({ id, provider: "vllm", name: id })),
            { id: "local", name: "local", provider: "custom" },
          ],
          routeVariants: [],
        },
        metadataSnapshot: createPluginMetadataSnapshotFixture(),
      },
    });
  const selection = await select();
  expect(selection).toMatchObject({
    ok: true,
    model: "current",
    workspaceFallbacks: ["vllm/second", "vllm/third"],
  });
  if (job.payload.kind !== "agentTurn") {
    throw new Error("expected agent turn");
  }
  job.payload.model = "vllm/third";
  expect(await select()).toMatchObject({
    ok: true,
    model: "third",
    modelSource: "payload",
    workspaceFallbacks: ["vllm/current", "vllm/second"],
  });
  job.payload.model = "vllm/third@vllm:other";
  expect(await select()).toMatchObject({
    model: "current",
    modelSource: "default",
    skippedPreferences: ["Task model vllm/third does not match the recorded account"],
  });
  job.payload.model = "vllm/removed";
  const refs = workspaceCronModels(cfg, job, endpoint);
  expect(refs).toEqual(["vllm/current", "vllm/second", "vllm/third"]);
  const options = {
    cfg,
    job,
    agentId: "main",
    provider: "vllm",
    model: "current",
    workspaceFallbacks: refs?.slice(1),
  };
  expect(resolveCronPreflightCandidates(options).map((x) => x.model)).toEqual([
    "current",
    "second",
    "third",
  ]);
  expect(workspaceCronModels(cfg, job, "https://different.example.com")).toBeUndefined();
  cfg.models?.providers?.vllm?.models.shift();
  expect(await select()).toMatchObject({
    ok: true,
    model: "second",
    workspaceFallbacks: ["vllm/third"],
  });
  const providers = cfg.models!.providers!;
  const defaults = cfg.agents!.defaults!;
  defaults.model = "vllm/third";
  defaults.models = {
    "custom/local": {},
    "custom/gone": {},
    "other/foreign": {},
    "custom/local@old": {},
  };
  providers.custom = {
    baseUrl: "https://custom.example.com/v1",
    apiKey: "custom:manual",
    models: [{ ...providers.vllm!.models[0]!, id: "local" }],
  };
  cfg.auth = { profiles: { "custom:manual": { provider: "custom", mode: "api_key" } } };
  expect(workspaceCronModels(cfg, job, endpoint)).toEqual([
    "vllm/second",
    "vllm/third",
    "custom/local",
  ]);
  // A restrictive picker must not be bypassed by the server's ordering.
  expect(await select()).toMatchObject({
    provider: "custom",
    model: "local",
    workspaceFallbacks: [],
  });
  defaults.models = { ...defaults.models, "vllm/second": {}, "vllm/third": {} };
  expect(await select()).toMatchObject({
    model: "third",
    modelSource: "default",
    workspaceFallbacks: ["vllm/second", "custom/local"],
  });
  job.payload.model = "custom/local";
  expect(await select()).toMatchObject({
    provider: "custom",
    model: "local",
    modelSource: "payload",
    workspaceFallbacks: ["vllm/third", "vllm/second"],
  });
  defaults.model = { primary: "custom/local" };
  expect(await select()).toMatchObject({
    model: "local",
    workspaceFallbacks: ["vllm/second", "vllm/third"],
  });
  delete job.payload.model;
  expect(await select()).toMatchObject({
    provider: "custom",
    model: "local",
    modelSource: "default",
    workspaceFallbacks: ["vllm/second", "vllm/third"],
  });
  delete cfg.auth.profiles!["custom:manual"];
  expect(workspaceCronModels(cfg, job, endpoint)).toEqual(["vllm/second", "vllm/third"]);
  expect(await select()).toMatchObject({
    provider: "vllm",
    model: "second",
    workspaceFallbacks: ["vllm/third"],
  });
  cfg.models?.providers?.vllm?.models.splice(0);
  expect(await select()).toMatchObject({ ok: false });
  job.inferenceBinding.profileId = "vllm:other";
  expect(workspaceCronModels(cfg, job, endpoint)).toBeUndefined();
});
