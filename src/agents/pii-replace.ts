import { sha256Hex } from "@openclaw/normalization-core/node-crypto";
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { privacyNoticeHandler } from "../askpepio/privacy-notice.js";
import {
  findConfiguredProviderModel,
  resolveMergedModelProviderConfig,
} from "../config/model-provider-config.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import type { PiiReplaceSelection } from "../shared/askpepio-privacy.js";
import { log } from "./embedded-agent-runner/logger.js";
import type { EmbeddedRunAttemptParams } from "./embedded-agent-runner/run/types.js";
import { canonicalizeProviderModelId } from "./provider-model-route.js";
import { independentTextTurn } from "./standalone-text.js";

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

// The privacy cache follows the admitted session, not the channel key or run ID.
export function piiSessionId(sessionId: string): string | undefined {
  const id = sessionId.trim();
  return id ? sha256Hex(`openclaw:pii:${id}`) : undefined;
}

/** Auxiliary routes can use a different model from the conversation that spawned them. */
export function resolvePiiSessionForModel(
  config: OpenClawConfig | undefined,
  model: { api: string; provider: string; id: string },
  sessionId: string | undefined,
): string | undefined {
  return sessionId &&
    config &&
    model.api === "openai-completions" &&
    modelSupportsPiiReplace({ config, provider: model.provider, model: model.id })
    ? piiSessionId(sessionId)
    : undefined;
}

/** A replayed scope pair would take precedence over the current turn's single boolean. */
export function omitPiiSelection(metadata: Record<string, unknown> | undefined) {
  const inherited = { ...metadata };
  delete inherited.pii_show_replacements;
  delete inherited.pii_replace;
  delete inherited.pii_replace_body;
  delete inherited.pii_replace_attachment;
  return inherited;
}

export function resolvePiiReplaceRequestMetadata(params: {
  config: OpenClawConfig;
  provider: string;
  model: string;
  sessionId: string;
  piiReplace: PiiReplaceSelection | undefined;
}): Record<string, unknown> | undefined {
  if (!modelSupportsPiiReplace(params)) {
    return undefined;
  }
  // The gateway may enforce PII even without an explicit user preference.
  const sessionId = piiSessionId(params.sessionId);
  const selection = params.piiReplace;
  const metadata = sessionId ? { session_id: sessionId } : undefined;
  if (selection === undefined) {
    return metadata;
  }
  if (typeof selection === "boolean") {
    return { ...metadata, pii_replace: selection };
  }
  // Older gateways only read pii_replace. Protect both sources there for either opt-in.
  return {
    ...metadata,
    pii_replace: true,
    pii_replace_body: selection === "body",
    pii_replace_attachment: selection === "attachments",
  };
}

export async function prepareAttemptPrivacy(
  attempt: EmbeddedRunAttemptParams,
  defaults: unknown,
  signal: AbortSignal,
) {
  const managedPrivacy =
    attempt.config &&
    modelSupportsPiiReplace({
      config: attempt.config,
      provider: attempt.model.provider,
      model: attempt.model.id,
    });
  if (!managedPrivacy || attempt.model.api !== "openai-completions") {
    return { managedPrivacy };
  }
  const onPrivacyNotice = privacyNoticeHandler(attempt.runId, attempt.sessionKey);
  const applyPrivacy = await preparePiiPayload(attempt, defaults, signal, Boolean(onPrivacyNotice));
  return { managedPrivacy, onPrivacyNotice, applyPrivacy };
}

// Finalize only the admitted managed Completions request. Hooks or a session fork
// may carry stale metadata, so only the current turn can opt in to attachment PII.
export async function preparePiiPayload(
  attempt: Pick<
    EmbeddedRunAttemptParams,
    "sessionId" | "config" | "streamParams" | "model" | "inputAttachmentMedia" | "media"
  > &
    Partial<
      Pick<EmbeddedRunAttemptParams, "prompt" | "inputProvenance" | "trigger" | "continuation">
    >,
  defaults: unknown,
  signal: AbortSignal,
  showReplacements = false,
) {
  const session = piiSessionId(attempt.sessionId);
  if (!session) {
    return undefined;
  }
  const selection = { ...attempt.streamParams?.metadata };
  delete selection.pii_show_replacements;
  const protectAttachments = selection?.pii_replace_attachment ?? selection?.pii_replace;
  const media = attempt.inputAttachmentMedia ?? attempt.media;
  let attachPdfs: ((payload: Record<string, unknown>) => void) | undefined;
  if (
    protectAttachments === true &&
    media?.some(
      (fact) =>
        fact.contentType === "application/pdf" &&
        !fact.source &&
        fact.url?.startsWith("media://inbound/"),
    )
  ) {
    if (!attempt.model.input.includes("image")) {
      throw new Error("PDF attachments require a model with image input");
    }
    const { prepareVisionPdfs } = await import("../askpepio/vision-pdf.js");
    const { resolveChatAttachmentMaxBytes } = await import("../gateway/chat-attachment-policy.js");
    attachPdfs = await prepareVisionPdfs(
      media,
      resolveChatAttachmentMaxBytes(attempt.config ?? {}),
      signal,
    );
  }
  return (payload: Record<string, unknown>) => {
    const started = performance.now();
    attachPdfs?.(payload);
    if (Array.isArray(payload.messages)) {
      const messages = payload.messages;
      // One input may span multiple user rows, followed by tool exchanges.
      const boundary = messages.findLastIndex((raw) => {
        const row = asOptionalRecord(raw);
        return (
          row?.role === "assistant" &&
          !(Array.isArray(row.tool_calls) && row.tool_calls.length) &&
          !row.function_call
        );
      });
      const prompt = attempt.prompt?.trim() ?? "";
      const standalone =
        !attempt.continuation &&
        !media?.length &&
        (attempt.inputProvenance?.kind === "external_user" ||
          (!attempt.inputProvenance && attempt.trigger === "user")) &&
        (independentTextTurn(prompt) ||
          /^(?:(?:请)?(?:忽略|不用参考|无需参考|不需要参考)(?:之前的|历史|上面的)(?:图片|附件|截图)|(?:please )?ignore (?:all )?(?:previous|earlier) (?:attachments|images))[，,。.!！;；]/iu.test(
            prompt,
          ));
      let attachments = 0;
      let latest = 0;
      let deferred = 0;
      let projected: unknown[] | undefined;
      for (const [index, raw] of messages.entries()) {
        const message = asOptionalRecord(raw);
        if (message?.role !== "user" || !Array.isArray(message.content)) {
          continue;
        }
        const count = message.content.filter((part) => {
          const type = asOptionalRecord(part)?.type;
          return type === "image_url" || type === "file";
        }).length;
        if (standalone && count && index < boundary) {
          deferred += count;
          projected ??= [...messages];
          projected[index] = {
            ...message,
            content: message.content.map((part) => {
              const type = asOptionalRecord(part)?.type;
              return type === "image_url" || type === "file"
                ? { type: "text", text: "[Earlier attachment available in conversation history]" }
                : part;
            }),
          };
          continue;
        }
        attachments += count;
        if (index > boundary) {
          latest += count;
        }
      }
      if (projected) {
        payload.messages = projected;
      }
      if (attachments || deferred) {
        log.info(
          `[model-privacy] stage=preflight history=${attachments - latest} current=${latest} deferred=${deferred} elapsedMs=${Math.round(performance.now() - started)}`,
        );
      }
      if (attachments > 8) {
        throw new Error("422 too_many_parts");
      }
    }
    payload.metadata = {
      ...omitPiiSelection({
        ...asOptionalRecord(defaults),
        ...asOptionalRecord(payload.metadata),
      }),
      ...selection,
      ...(showReplacements ? { pii_show_replacements: true } : {}),
      session_id: session,
    };
  };
}
