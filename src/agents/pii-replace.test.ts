import { buildOpenAICompletionsParams } from "@openclaw/ai/transports";
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { describe, expect, it } from "vitest";
import { createTestModelDefinition } from "../commands/test-runtime-config-helpers.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import type { PiiReplaceSelection } from "../shared/askpepio-privacy.js";
import { modelSupportsPiiReplace, resolvePiiReplaceRequestMetadata } from "./pii-replace.js";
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
