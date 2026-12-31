import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expectDefined } from "@openclaw/normalization-core";
import { afterEach, expect, it, vi } from "vitest";
import { createDueIsolatedJob } from "../../../test/helpers/cron/service-regression-fixtures.js";
import { persistAuthProfileBatch } from "../../agents/auth-profiles/upsert-with-lock.js";
import { providerResponse } from "../../agents/embedded-agent-runner.wire.test-support.js";
import { createEmbeddedAgentRunnerOpenAiConfig } from "../../agents/test-helpers/embedded-agent-runner-e2e-fixtures.js";
import { setRuntimeConfigSnapshot } from "../../config/runtime-snapshot.js";
import type { AgentModelEntryConfig } from "../../config/types.agent-defaults.js";
import { toErrorObject } from "../../infra/errors.js";
import { readTranscriptMessages } from "../../sessions/user-turn-transcript.test-support.js";
import { readModelFallbackNotice } from "../../shared/model-fallback-notice.js";
import { withOpenClawTestState } from "../../test-utils/openclaw-test-state.js";
import { captureCronInferenceBinding } from "../inference-binding.runtime.js";
import { TEST_SCHEDULED_OCCURRENCE } from "../scheduled-occurrence.test-support.js";
// Keep lazy runner imports outside the turn's timeout budget.
import "./run-executor.runtime.js";
import "./run-embedded.runtime.js";
import { runCronIsolatedAgentTurn } from "./run.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each([
  { workspace: false, pin: undefined, clientDefault: "mock-openai/primary" },
  { workspace: true, pin: "mock-openai/removed", clientDefault: "mock-openai/primary" },
  { workspace: true, pin: "mock-openai/primary", clientDefault: "mock-openai/backup" },
  { workspace: true, pin: "personal/primary", clientDefault: "mock-openai/backup" },
  { workspace: true, pin: "personal/primary", clientDefault: "personal/primary@removed" },
  { workspace: true, pin: undefined, clientDefault: "personal/primary" },
])(
  "routes one cron turn through provider failures (workspace=$workspace, pin=$pin, default=$clientDefault)",
  ({ workspace, pin, clientDefault }) =>
    withOpenClawTestState({ label: "cron-fallback-transcript" }, async (state) => {
      await mkdir(state.agentDir(), { recursive: true });
      await writeFile(
        path.join(state.agentDir(), "settings.json"),
        JSON.stringify({ retry: { provider: { maxRetries: 0 } } }),
      );
      const profileId = workspace ? "mock-openai:manual" : "mock-openai:cron-fixture";
      if (workspace) {
        vi.spyOn(
          await import("../../askpepio/browser-login.js"),
          "activeWorkspaceModelEndpoint",
        ).mockReturnValue("http://127.0.0.1:44080/v1");
      }
      const failBoth = clientDefault === "personal/primary";
      const custom = failBoth || pin === "personal/primary";
      const distinctDefault = clientDefault === "mock-openai/backup";
      const config = createEmbeddedAgentRunnerOpenAiConfig(
        distinctDefault ? ["first", "backup", "primary"] : ["backup", "primary"],
      );
      config.plugins = { enabled: false };
      const models = expectDefined(config.models, "model fixture");
      const provider = expectDefined(models.providers?.openai, "provider fixture");
      models.providers = {
        "mock-openai": {
          ...provider,
          models: custom ? provider.models.slice(0, -1) : provider.models,
          apiKey: workspace ? profileId : undefined,
          baseUrl: "http://127.0.0.1:44080/v1",
          timeoutSeconds: 2,
          request: { allowPrivateNetwork: true },
        },
      };
      if (custom) {
        models.providers.personal = {
          ...provider,
          models: provider.models.slice(-1),
          apiKey: "synthetic-personal-key",
          baseUrl: "http://127.0.0.1:44081/v1",
          timeoutSeconds: 2,
          request: { allowPrivateNetwork: true },
        };
      }
      models.catalogRefresh = { enabled: false };
      config.auth = {
        profiles: { [profileId]: { provider: "mock-openai", mode: "api_key" } },
        order: { "mock-openai": [profileId] },
      };
      const modelConfig = (): AgentModelEntryConfig => ({
        agentRuntime: { id: "openclaw" },
        params: { transport: "sse", openaiWsWarmup: false },
      });
      config.agents = {
        entries: { main: { agentDir: state.agentDir(), workspace: state.workspaceDir } },
        defaults: {
          workspace: state.workspaceDir,
          model: {
            primary: clientDefault,
            fallbacks: workspace ? [] : ["mock-openai/backup"],
          },
          models: {
            ...(distinctDefault ? { "mock-openai/first": modelConfig() } : {}),
            [custom ? "personal/primary" : "mock-openai/primary"]: modelConfig(),
            "mock-openai/backup": modelConfig(),
          },
        },
      };
      setRuntimeConfigSnapshot(config);
      await persistAuthProfileBatch({
        stateDir: state.stateDir,
        profiles: [
          {
            profileId,
            credential: { type: "api_key", provider: "mock-openai", key: "synthetic-cron-key" },
          },
        ],
      });
      const inferenceBinding = expectDefined(
        await captureCronInferenceBinding({
          cfg: config,
          agentId: "main",
          model: "mock-openai/backup",
        }),
        "stored inference account",
      );
      const requests: string[] = [];
      const timeoutAdvances: ReturnType<typeof vi.advanceTimersByTimeAsync>[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, options) => {
        const request = new Request(_url, options);
        const body = JSON.parse(await request.text()) as { model: string };
        const personal = custom && body.model === "primary";
        expect(new URL(request.url).port).toBe(personal ? "44081" : "44080");
        expect(request.headers.get("authorization")).toBe(
          personal ? "Bearer synthetic-personal-key" : "Bearer synthetic-cron-key",
        );
        requests.push(body.model);
        if (failBoth) {
          return Response.json(
            { error: { message: personal ? "Model not available" : "Invalid API key" } },
            { status: personal ? 403 : 401 },
          );
        }
        if (body.model !== "primary") {
          return providerResponse({
            api: "openai-responses",
            model: body.model,
            id: "fallback-response",
            messageId: "fallback-message",
            text: "Fallback report",
            calls: [],
          }).response;
        }
        const { signal } = request;
        return await new Promise<Response>((_resolve, reject) => {
          const abort = () => {
            vi.useRealTimers();
            reject(toErrorObject(signal.reason, "request aborted"));
          };
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) {
            abort();
          }
          const advance = vi.advanceTimersByTimeAsync(2_001);
          advance.catch(reject);
          timeoutAdvances.push(advance);
        });
      });
      const message = "Reply exactly Fallback report";
      const result = await runCronIsolatedAgentTurn({
        occurrence: TEST_SCHEDULED_OCCURRENCE,
        cfg: config,
        onExecutionPhase: ({ phase, model }) => {
          if (!failBoth && phase === "model_call_started" && model === "primary") {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          }
        },
        deps: {},
        deliveryAttemptFence: null,
        agentId: "main",
        sessionKey: "cron:fallback-transcript",
        message,
        job: {
          ...createDueIsolatedJob({ id: "fallback-transcript", nowMs: 1, nextRunAtMs: 1 }),
          inferenceBinding,
          name: "Fallback transcript proof",
          enabled: false,
          schedule: { kind: "every", everyMs: 3_600_000 },
          wakeMode: "now",
          payload: {
            kind: "agentTurn",
            message,
            ...(pin ? { model: pin } : {}),
            timeoutSeconds: 120,
            toolsAllow: [],
          },
          state: {},
        },
      });

      await Promise.all(timeoutAdvances);
      vi.useRealTimers();
      expect(requests, result.error).toEqual(["primary", "backup"]);
      if (failBoth) {
        expect(result).toMatchObject({ status: "error", provider: "mock-openai", model: "backup" });
        const trace = result.diagnostics?.entries.map((entry) => entry.message).join("\n");
        expect(trace).toContain("personal/primary");
        expect(trace).toContain("mock-openai/backup");
        expect(trace).not.toContain("synthetic-");
        return;
      }
      expect(result, JSON.stringify({ result, requests })).toMatchObject({
        status: "ok",
        outputText: "Fallback report",
        model: "backup",
        provider: "mock-openai",
      });
      const primary = custom ? "personal/primary" : "mock-openai/primary";
      if (workspace) {
        const trace = result.diagnostics?.entries.map((entry) => entry.message).join("\n");
        expect(trace).toContain(`${primary} (timeout) → mock-openai/backup`);
        if (pin === "mock-openai/removed") {
          expect(trace).toContain("mock-openai/removed");
        }
      }
      const messages = await readTranscriptMessages({
        sessionId: result.sessionId!,
        sessionKey: result.sessionKey!,
        storePath: path.join(state.agentDir(), "openclaw-agent.sqlite"),
      });
      const userMessages = messages.filter((entry) => entry.role === "user");
      expect(userMessages).toHaveLength(1);
      expect(userMessages[0]).not.toHaveProperty("display", false);
      expect(messages.map(readModelFallbackNotice).filter(Boolean)).toMatchObject([
        {
          kind: "model-fallback",
          fromModel: primary,
          toModel: "mock-openai/backup",
          reason: "timeout",
        },
      ]);
      expect(
        messages.filter(
          (entry) =>
            entry.role === "assistant" &&
            entry.stopReason === "stop" &&
            !readModelFallbackNotice(entry),
        ),
      ).toHaveLength(1);
    }),
);
