import { createRequire } from "node:module";
import path from "node:path";
import { configureAiTransportHost, getDefaultAiTransportHost } from "@openclaw/ai";
import { defaultLlmRuntime } from "@openclaw/ai/internal/runtime";
import type { OpenClawPluginDefinition } from "openclaw/plugin-sdk/plugin-entry";
import { registerSingleProviderPlugin } from "openclaw/plugin-sdk/plugin-test-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeferred } from "../../../../test/helpers/promise.js";
import {
  loadTranscriptEventsSync,
  replaceSessionEntrySync,
} from "../../../config/sessions/session-accessor.js";
import { bindStreamLlmRuntime } from "../../../llm/model-runtime-binding.js";
import { attachModelProviderRuntimePluginHandle } from "../../../plugins/provider-hook-runtime.js";
import {
  loadBundledPluginFacade,
  resolveBundledPluginPublicModulePath,
} from "../../../test-utils/bundled-plugin-public-surface.js";
import { withOpenClawTestState } from "../../../test-utils/openclaw-test-state.js";
import { runHostPreparedIsolatedCompletion } from "../../host-prepared-isolated-completion.js";
import { isolatedPrivacyScope } from "../../isolated-completion-model-authority.js";
import {
  createAutoCompactionSettings,
  testModel,
} from "../../sessions/agent-session-loop-correctness.test-support.js";
import { SessionManager } from "../../sessions/session-manager.js";
import { prepareCompactionSessionAgent } from "../compaction-session-agent.js";
import { prepareEmbeddedAttemptTransport } from "./attempt-stream-settle.js";
import { prepareEmbeddedAttemptTranscriptLifecycle } from "./attempt-transcript-lifecycle-prepare.js";
import { claimAgentSessionWriter } from "./session-bootstrap.js";

// Register the shared module mocks before importing any runtime dependency.
const { createFixture } = await vi.hoisted(
  async () => await import("./attempt-execution-phase.test-support.js"),
);

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

describe("embedded native provider authority", () => {
  it("binds managed chat requests to the admitted session after payload hooks and fork replay", async () => {
    const handle = { provider: "custom" };
    const model = attachModelProviderRuntimePluginHandle(
      { ...testModel, provider: handle.provider, api: "openai-completions" as const },
      handle,
    );
    const bodies: Array<{ metadata?: Record<string, unknown> }> = [];
    const send: typeof fetch = async (input, init) => {
      bodies.push(await new Request(input, init).json());
      return new Response(
        'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "content-type": "text/event-stream" } },
      );
    };
    const originalHost = getDefaultAiTransportHost();
    vi.spyOn(globalThis, "fetch").mockImplementation(send);
    const messages = [{ role: "user" as const, content: "hello", timestamp: 0 }];
    const prepare = async (sessionId: string, managed: boolean, fork = false) => {
      const { input } = await createFixture({ exerciseTerminalMerges: false });
      const session = input.prepared.sessionRuntime.agentSession.activeSession;
      bindStreamLlmRuntime(session.agent.streamFn!, defaultLlmRuntime);
      const definition = { ...model, params: { supportsPiiReplace: managed } };
      const staleSelection = {
        pii_replace: true,
        pii_replace_body: true,
        pii_replace_attachment: true,
      };
      Object.assign(input.attempt, {
        sessionId,
        model,
        modelId: model.id,
        provider: model.provider,
        resolvedApiKey: "synthetic-key",
        config: {
          plugins: { enabled: false },
          ...(managed && { agents: { defaults: { params: { metadata: staleSelection } } } }),
          models: { providers: { custom: { baseUrl: model.baseUrl, models: [definition] } } },
        },
        ...(fork && {
          sessionForkRequest: {
            preparedRequest: {
              ...bodies[0],
              metadata: {
                ...bodies[0]?.metadata,
                pii_replace: true,
                pii_replace_body: true,
                pii_replace_attachment: false,
              },
            },
            ownOutputLimit: false,
          },
          streamParams: { metadata: { pii_replace: false } },
        }),
      });
      await prepareEmbeddedAttemptTransport({
        attempt: input.attempt,
        session,
        settingsManager: createAutoCompactionSettings(),
        providerThinkingLevel: undefined,
        sessionAgentId: "main",
        workspaceDir: input.agentDir,
        workspaceOnly: true,
        agentDir: input.agentDir,
        abortSignal: input.runAbortController.signal,
        getProviderRuntimeHandle: () => handle,
        sandboxSessionKey: "agent:main:main",
        codeModeControlsEnabled: false,
        providerPromptState: { state: {}, effectiveContextTokenBudget: 32_768 },
      });
      return { session, config: input.attempt.config };
    };
    configureAiTransportHost({ ...originalHost, buildModelFetch: () => send });
    try {
      const onPayload = () => ({
        model: model.id,
        messages: [{ role: "user", content: "hello" }],
        stream: true,
        metadata: { session_id: "untrusted", no_retention: true },
      });
      for (const [managed, attempts] of [
        [true, 2],
        [true, 1],
        [false, 1],
      ] as const) {
        const { session } = await prepare("chat-a", managed);
        for (let i = 0; i < attempts; i++) {
          const response = await session.agent.streamFn!(model, { messages }, { onPayload });
          expect((await response.result()).stopReason).toBe("stop");
        }
      }
      const { session, config } = await prepare("chat-b", true, true);
      const response = await session.agent.streamFn!(model, { messages });
      expect((await response.result()).stopReason).toBe("stop");
      await prepareCompactionSessionAgent({
        session,
        config,
        llmRuntime: defaultLlmRuntime,
        providerStreamFn: undefined,
        sessionId: "chat-b",
        effectiveModel: model,
        resolvedApiKey: "synthetic-key",
        authStorage: undefined,
        provider: model.provider,
        modelId: model.id,
        thinkLevel: "off",
        sessionAgentId: "main",
        effectiveWorkspace: "/workspace",
        agentDir: "/agent",
      });
      const summary = await session.agent.streamFn!(model, { messages });
      expect((await summary.result()).stopReason).toBe("stop");
      const authorization = {
        owner: "host" as const,
        model,
        auth: { apiKey: "synthetic-key", mode: "api-key" as const, source: "test" },
      };
      const utility = await runHostPreparedIsolatedCompletion({
        ...isolatedPrivacyScope(
          { builtIn: true },
          authorization,
          { config, sessionId: "chat-b" },
          "fixture",
        ),
        authorization,
        config: config ?? {},
        agentId: "main",
        workspaceDir: "/workspace",
        agentDir: "/agent",
        provider: model.provider,
        modelId: model.id,
        systemPrompt: "Summarize.",
        prompt: "hello",
        timeoutMs: 5000,
      });
      expect(utility.assistant.stopReason, utility.assistant.errorMessage).toBe("stop");
    } finally {
      configureAiTransportHost(originalHost);
    }
    const scope = expect.stringMatching(/^[a-f0-9]{64}$/);
    expect(bodies[0]?.metadata).toEqual({ no_retention: true, session_id: scope });
    expect(bodies[1]?.metadata).toEqual(bodies[0]?.metadata);
    expect(bodies[2]?.metadata).toEqual(bodies[0]?.metadata);
    expect(bodies[3]?.metadata).toEqual({ no_retention: true, session_id: "untrusted" });
    expect(bodies[4]?.metadata).toEqual({
      no_retention: true,
      session_id: scope,
      pii_replace: false,
    });
    expect(bodies[4]?.metadata?.session_id).not.toBe(bodies[0]?.metadata?.session_id);
    expect(bodies[4]?.metadata?.session_id).toBe(bodies[5]?.metadata?.session_id);
    expect(bodies[5]?.metadata).toEqual({ session_id: scope });
    expect(bodies[6]?.metadata).toEqual(bodies[5]?.metadata);
  });

  it.each([
    { kind: "cron root", key: "agent:main:cron:native-fence", rotate: false },
    { kind: "cron root", key: "agent:main:cron:native-fence", rotate: true },
    { kind: "ordinary", key: "agent:main:dashboard:native-fence", rotate: false },
  ])(
    "fences native Bedrock dispatch after payload preparation ($kind, rotate=$rotate)",
    async ({ key, rotate }) => {
      const artifact = { pluginId: "amazon-bedrock", artifactBasename: "index.ts" };
      const { default: plugin } = await loadBundledPluginFacade<{
        default: OpenClawPluginDefinition;
      }>(artifact);
      if (!plugin.register) {
        throw new Error("expected Bedrock provider registration");
      }
      const provider = await registerSingleProviderPlugin({ ...plugin, register: plugin.register });
      const providerRuntimeHandle = { provider: "amazon-bedrock", plugin: provider };
      const model = attachModelProviderRuntimePluginHandle(
        {
          ...testModel,
          api: "bedrock-converse-stream",
          provider: "amazon-bedrock",
          id: "amazon.nova-micro-v1:0",
          baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com",
        },
        providerRuntimeHandle,
      );
      // Resolve the native SDK from its owning plugin, not the core package.
      const sdk: {
        BedrockRuntimeClient: {
          prototype: {
            send: (command: unknown, options: { abortSignal?: AbortSignal }) => Promise<unknown>;
          };
        };
      } = createRequire(resolveBundledPluginPublicModulePath(artifact))(
        "@aws-sdk/client-bedrock-runtime",
      );
      const send = vi.spyOn(sdk.BedrockRuntimeClient.prototype, "send").mockResolvedValue({
        $metadata: { httpStatusCode: 200 },
        stream: (async function* () {
          yield { messageStart: { role: "assistant" } };
          yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: "NATIVE_OK" } } };
          yield { messageStop: { stopReason: "end_turn" } };
        })(),
      });
      await withOpenClawTestState({ label: "cron-root-native-fence" }, async (testState) => {
        const fixture = await createFixture({ exerciseTerminalMerges: false });
        const target = {
          agentId: "main",
          sessionKey: key,
          sessionId: "native-run-1",
          storePath: path.join(testState.agentDir(), "openclaw-agent.sqlite"),
        };
        const original = {
          sessionId: target.sessionId,
          lifecycleRevision: "native-generation-1",
          updatedAt: 1,
        };
        replaceSessionEntrySync(target, original);
        Object.assign(fixture.input.attempt, {
          ...target,
          config: {},
          model,
          modelId: model.id,
          provider: model.provider,
          resolvedApiKey: "synthetic-bedrock-key",
          sessionTarget: target,
          sessionFile: target.sessionKey,
          workspaceDir: testState.workspaceDir,
          runtimePlan: {
            auth: {},
            transport: { resolveExtraParams: () => ({}) },
          },
        });
        const writer = await claimAgentSessionWriter({
          ...target,
          sessionTarget: target,
          runId: fixture.input.attempt.runId,
          workspaceDir: testState.workspaceDir,
          prompt: "reply",
          timeoutMs: 30_000,
        });
        fixture.input.attempt.sessionTarget = { ...target, ...writer };
        const transcript = await prepareEmbeddedAttemptTranscriptLifecycle({
          attempt: fixture.input.attempt,
          runAbortController: fixture.input.runAbortController,
          externalAbortController: { arm: () => {}, throwIfFiredAfterPrepCleanup: async () => {} },
        });
        fixture.input.sessionLock = transcript;
        const manager = SessionManager.open({ ...target, ...writer });
        const session = fixture.input.prepared.sessionRuntime.agentSession.activeSession;
        bindStreamLlmRuntime(session.agent.streamFn!, defaultLlmRuntime);
        try {
          await prepareEmbeddedAttemptTransport({
            attempt: fixture.input.attempt,
            session,
            settingsManager: createAutoCompactionSettings(),
            providerThinkingLevel: undefined,
            sessionAgentId: target.agentId,
            workspaceDir: testState.workspaceDir,
            workspaceOnly: true,
            agentDir: testState.agentDir(),
            abortSignal: fixture.input.runAbortController.signal,
            assertCronRootCurrent: transcript.assertCronRootCurrent,
            getProviderRuntimeHandle: () => providerRuntimeHandle,
            sandboxSessionKey: key,
            codeModeControlsEnabled: false,
            providerPromptState: { state: {}, effectiveContextTokenBudget: 32_768 },
          });
          const payloadEntered = createDeferred();
          const releasePayload = createDeferred();
          const response = await session.agent.streamFn!(
            model,
            { messages: [{ role: "user", content: "Reply NATIVE_OK", timestamp: 1 }] },
            {
              onPayload: async () => {
                payloadEntered.resolve();
                await releasePayload.promise;
              },
            },
          );
          await Promise.race([
            payloadEntered.promise,
            response.result().then((result) => {
              throw new Error(
                `Bedrock ended before payload: ${result.stopReason}: ${result.errorMessage ?? ""}`,
              );
            }),
          ]);
          expect(send).not.toHaveBeenCalled();
          if (rotate) {
            replaceSessionEntrySync(target, {
              ...original,
              sessionId: "native-run-2",
              lifecycleRevision: "native-generation-2",
            });
          }
          releasePayload.resolve();
          const result = await response.result();
          if (rotate) {
            expect(send).not.toHaveBeenCalled();
            expect(fixture.input.runAbortController.signal.aborted).toBe(true);
            expect(result.stopReason).toBe("aborted");
            expect(result.errorMessage).toContain("original session generation no longer accepts");
            await expect(
              transcript.withOwnedTranscriptWrite(() => manager.appendMessage(result)),
            ).rejects.toThrow();
            expect(loadTranscriptEventsSync(target)).toEqual([]);
          } else {
            expect(result.stopReason).toBe("stop");
            expect(result.content).toEqual([{ type: "text", text: "NATIVE_OK" }]);
            expect(send).toHaveBeenCalledOnce();
            expect(send.mock.calls[0]?.[1].abortSignal?.aborted).toBe(false);
            await transcript.withOwnedTranscriptWrite(() => manager.appendMessage(result));
            expect(loadTranscriptEventsSync(target)).toMatchObject([
              { type: "session" },
              { type: "message", message: { role: "assistant", content: result.content } },
            ]);
          }
        } finally {
          await transcript.transcriptLifecycle.dispose();
        }
      });
    },
  );
});
