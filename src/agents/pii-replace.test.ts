import { buildOpenAICompletionsParams } from "@openclaw/ai/transports";
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { describe, expect, it } from "vitest";
import { createTestModelDefinition } from "../commands/test-runtime-config-helpers.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import type { PiiReplaceSelection } from "../shared/askpepio-privacy.js";
import {
  modelSupportsPiiReplace,
  preparePiiPayload,
  resolvePiiReplaceRequestMetadata,
} from "./pii-replace.js";
import { makeProviderModelFixture } from "./test-helpers/provider-model-fixture.js";

describe("modelSupportsPiiReplace", () => {
  const config: OpenClawConfig = {
    models: {
      providers: {
        vllm: {
          baseUrl: "https://example.test/v1",
          api: "openai-completions",
          models: [
            createTestModelDefinition("enabled", { params: { supportsPiiReplace: true } }),
            createTestModelDefinition("plain"),
          ],
        },
      },
    },
  };

  it("requires the capability on the exact configured model", () => {
    expect(modelSupportsPiiReplace({ config, provider: "vllm", model: "enabled" })).toBe(true);
    expect(modelSupportsPiiReplace({ config, provider: "vllm", model: "plain" })).toBe(false);
    expect(modelSupportsPiiReplace({ config, provider: "other", model: "enabled" })).toBe(false);
  });

  it.each([
    ["enabled", undefined, undefined],
    ["enabled", true, { pii_replace: true }],
    ["enabled", false, { pii_replace: false }],
    ["plain", true, undefined],
    ["plain", "attachments", undefined],
  ] as const)("projects %s with preference %s to %s", (model, piiReplace, expected) => {
    expect(
      resolvePiiReplaceRequestMetadata({
        config,
        provider: "vllm",
        model,
        piiReplace,
        sessionId: " ",
      }),
    ).toEqual(expected);
  });

  it("sends an opaque session scope across managed chat retries regardless of the PII preference", () => {
    function metadata(sessionId: string, piiReplace?: PiiReplaceSelection, model = "enabled") {
      const provider = "vllm";
      const request = buildOpenAICompletionsParams(
        makeProviderModelFixture<"openai-completions">({
          provider,
          id: model,
          api: "openai-completions",
          baseUrl: "https://example.test/v1",
        }),
        {
          messages: [{ role: "user", content: "Runtime: test | session=untrusted", timestamp: 1 }],
        },
        {
          metadata: resolvePiiReplaceRequestMetadata({
            config,
            provider,
            model,
            piiReplace,
            sessionId,
          }),
        },
      );
      return asOptionalRecord(request.metadata);
    }
    const first = metadata("chat-a", true);
    expect(first).toEqual({
      pii_replace: true,
      session_id: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(metadata("chat-a", true)).toEqual(first);
    expect(metadata("chat-b", true)).not.toEqual(first);
    expect(metadata("chat-a", false)).toEqual({
      session_id: first?.session_id,
      pii_replace: false,
    });
    expect(metadata("chat-a", "body")).toEqual({
      session_id: first?.session_id,
      pii_replace: true,
      pii_replace_body: true,
      pii_replace_attachment: false,
    });
    expect(metadata("chat-a", "attachments")).toEqual({
      session_id: first?.session_id,
      pii_replace: true,
      pii_replace_body: false,
      pii_replace_attachment: true,
    });
    expect(metadata("chat-a")).toStrictEqual({ session_id: first?.session_id });
    expect(metadata("chat-a", true, "plain")).toBeUndefined();
  });
});

it("ignores inherited PDF opt-ins and rejects attachment-only delivery to a text model", async () => {
  const attempt = {
    sessionId: "test-session",
    model: makeProviderModelFixture<"openai-completions">({
      provider: "example",
      id: "text",
      api: "openai-completions",
      baseUrl: "https://example.invalid/v1",
    }),
    media: [{ contentType: "application/pdf", url: "media://inbound/current.pdf" }],
  };
  const signal = new AbortController().signal;
  const project = await preparePiiPayload(
    {
      ...attempt,
      streamParams: {
        metadata: { pii_replace: true, pii_replace_body: true, pii_replace_attachment: false },
      },
    },
    { pii_replace_attachment: true },
    signal,
  );
  const payload = {
    metadata: { pii_replace_attachment: true },
    messages: [{ role: "user", content: "test" }],
  };
  project?.(payload);
  expect(payload.messages[0].content).toBe("test");
  expect(payload.metadata.pii_replace_attachment).toBe(false);
  await expect(
    preparePiiPayload(
      {
        ...attempt,
        streamParams: {
          metadata: { pii_replace: true, pii_replace_body: false, pii_replace_attachment: true },
        },
      },
      undefined,
      signal,
    ),
  ).rejects.toThrow("image input");
});

it("checks the final managed request including history before dispatch", async () => {
  const project = await preparePiiPayload(
    {
      sessionId: "example",
      model: makeProviderModelFixture<"openai-completions">({
        provider: "example",
        id: "vision",
        api: "openai-completions",
        baseUrl: "https://example.invalid/v1",
      }),
    },
    {},
    new AbortController().signal,
  );
  const user = { role: "user", content: Array.from({ length: 8 }, () => ({ type: "image_url" })) };
  expect(() => project?.({ messages: [user, { role: "user", content: "next" }] })).not.toThrow();
  expect(() =>
    project?.({ messages: [user, { role: "user", content: [{ type: "file" }] }] }),
  ).toThrow("422 too_many_parts");
});

it.each([
  ["纯文字测试，不需要参考图片或调用工具。只回答 21 加 16 的结果。", "user", true],
  ["再看看上面的截图，不要调用工具。", "user", false],
  ["hello", "cron", false],
  ["忽略之前的附件，帮我总结下面的文字", "user", true],
] as const)("projects only unrelated completed media for %s", async (prompt, trigger, defer) => {
  const project = await preparePiiPayload(
    {
      prompt,
      trigger,
      sessionId: "example",
      streamParams: { metadata: { pii_replace: true } },
      model: makeProviderModelFixture<"openai-completions">({
        provider: "example",
        id: "vision",
        api: "openai-completions",
        baseUrl: "https://example.invalid/v1",
      }),
    },
    {},
    new AbortController().signal,
  );
  const old = { role: "user", content: [{ type: "image_url" }, { type: "text", text: "history" }] };
  const input = [
    old,
    { role: "assistant", content: "done" },
    { role: "user", content: [{ type: "file" }] },
    { role: "user", content: prompt },
    { role: "assistant", tool_calls: [{ id: "tool" }] },
  ];
  const payload = { messages: input, metadata: {} };
  project?.(payload);
  expect(payload.messages[0]).toMatchObject({
    content: [{ type: defer ? "text" : "image_url" }, { type: "text", text: "history" }],
  });
  expect(payload.messages.slice(1)).toEqual(input.slice(1));
  expect(old.content[0]?.type).toBe("image_url");
  expect(payload.metadata).toMatchObject({ pii_replace: true });
});
