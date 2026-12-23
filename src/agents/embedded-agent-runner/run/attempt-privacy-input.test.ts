import { convertToLlm } from "@openclaw/agent-core";
import { configureAiTransportHost, getDefaultAiTransportHost } from "@openclaw/ai";
import { defaultLlmRuntime } from "@openclaw/ai/internal/runtime";
import {
  SYSTEM_PROMPT_RELOCATABLE_BOUNDARY,
  SYSTEM_PROMPT_RELOCATABLE_BOUNDARY_END,
} from "@openclaw/ai/internal/shared";
import { sha256Hex } from "@openclaw/normalization-core/node-crypto";
import { expect, it, vi } from "vitest";
import { bindStreamLlmRuntime } from "../../../llm/model-runtime-binding.js";
import { attachModelProviderRuntimePluginHandle } from "../../../plugins/provider-hook-runtime.js";
import {
  createAutoCompactionSettings,
  testModel,
} from "../../sessions/agent-session-loop-correctness.test-support.js";
import { normalizeMessagesForLlmBoundary } from "./attempt-llm-boundary.js";
import { prepareEmbeddedAttemptTransport } from "./attempt-stream-settle.js";
import { buildSystemUpdateMessage } from "./runtime-context-prompt.js";

const { createFixture } = await vi.hoisted(
  async () => await import("./attempt-execution-phase.test-support.js"),
);

it("sends only verified user text offsets to a privacy-enabled chat gateway", async () => {
  const handle = { provider: "custom" };
  const model = attachModelProviderRuntimePluginHandle(
    { ...testModel, provider: handle.provider, api: "openai-completions" as const },
    handle,
  );
  const bodies: Array<{ metadata?: Record<string, unknown>; messages: unknown[] }> = [];
  const send: typeof fetch = async (input, init) => {
    bodies.push(await new Request(input, init).json());
    return new Response(
      'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  const originalHost = getDefaultAiTransportHost();
  const direct = "通知🙂 current@example.org";
  const prefix = `🧩 ${direct} plugin@example.org\n\n`;
  const wrapped = prefix + direct + "\n\nextra@example.org";
  const footer = "Generated host@example.org";
  const update = "New wording for internal@example.org";
  const user = { role: "user" as const, content: direct, timestamp: 1 };
  const transcript = {
    ...user,
    __openclaw: { modelPromptProjection: { version: 1, text: wrapped } },
  };
  const messages = convertToLlm(
    normalizeMessagesForLlmBoundary(
      [user, buildSystemUpdateMessage(update, "prompt-update", false)],
      {
        trackUserInput: true,
        userTranscriptContexts: [{ runtimeMessage: user, transcriptMessage: transcript }],
      },
    ),
  );
  configureAiTransportHost({ ...originalHost, buildModelFetch: () => send });
  const network = vi.spyOn(globalThis, "fetch").mockImplementation(send);
  try {
    for (const managed of [true, false]) {
      const { input } = await createFixture({ exerciseTerminalMerges: false });
      const session = input.prepared.sessionRuntime.agentSession.activeSession;
      bindStreamLlmRuntime(session.agent.streamFn!, defaultLlmRuntime);
      const definition = { ...model, params: { supportsPiiReplace: managed } };
      Object.assign(input.attempt, {
        model,
        modelId: model.id,
        provider: model.provider,
        resolvedApiKey: "synthetic-key",
        config: {
          plugins: { enabled: false },
          models: { providers: { custom: { baseUrl: model.baseUrl, models: [definition] } } },
        },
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
      const systemPrompt = `Stable${SYSTEM_PROMPT_RELOCATABLE_BOUNDARY}${footer}${SYSTEM_PROMPT_RELOCATABLE_BOUNDARY_END}`;
      const response = await session.agent.streamFn!(model, { messages, systemPrompt });
      const result = await response.result();
      expect(result.stopReason, result.errorMessage).toBe("stop");
    }
  } finally {
    network.mockRestore();
    configureAiTransportHost(originalHost);
  }
  const wireText = wrapped + "\n\n" + footer;
  expect(bodies[0]?.messages).toEqual([
    { role: "system", content: "Stable" },
    { role: "user", content: wireText },
    { role: "user", content: update },
  ]);
  expect(bodies[0]?.metadata?.openclaw_input).toEqual({
    version: 1,
    messages: [
      {
        index: 1,
        sha256: sha256Hex(wireText),
        ranges: [[46, 69]],
      },
      { index: 2, sha256: sha256Hex(update), ranges: [] },
    ],
  });
  expect(bodies[1]?.metadata?.openclaw_input).toBeUndefined();
  expect(bodies[1]?.messages).toEqual(bodies[0]?.messages);
});
