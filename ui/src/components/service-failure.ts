import {
  IMAGE_REJECTION_NOTICES,
  imageRejection,
  isPrivacyBlockError,
  LEGACY_PRIVACY_BLOCK_NOTICE,
  PRIVACY_BLOCK_NOTICE,
  REQUEST_DENIED_NOTICE,
} from "../../../src/shared/privacy-block.js";
import type { RunFailureCause } from "../../../src/shared/run-failure-notice.js";
import { privacyBlockText } from "../lib/chat/privacy-block-text.ts";
import { formatUiExternalText } from "../lib/format-error.ts";
import { productErrorText } from "../product-branding.ts";
import { formatWebUiIconErrorText } from "./error-presentation.ts";

// Classify only system errors, before branding or translating a historical summary.
export function serviceFailure(summary: string, locale: string, cause?: RunFailureCause) {
  if (cause?.privacyBlock) {
    return { kind: "blocked", detail: privacyBlockText(cause.privacyBlock) };
  }
  const display = formatWebUiIconErrorText(summary);
  // Some saved errors have already had only their app name branded.
  const original = display
    .trim()
    .replace(
      /in the (?:Ask ?Pepio|OpenClaw) app(?: or run\s+`openclaw configure`)?\.$/u,
      "in the OpenClaw app or run `openclaw configure`.",
    );
  const matches = (text: string) => original === text || original.endsWith(`: ${text}`);
  const zh = locale.startsWith("zh");
  // Old clients saved the formatted rejection without the numeric HTTP status.
  const saved = /^LLM request rejected: (.+)$/u.exec(original)?.[1]?.replaceAll("\\_", "_");
  const imageError = imageRejection(original) ?? imageRejection(saved, 422);
  const imageReasons = {
    attachment_credential: "图片中含有登录凭据，请移除后重新上传。",
    no_image_text: "未识别到可供隐私检查的文字，请尝试上传更清晰的图片。",
    invalid_image_text: "无法验证图片中的文字，请尝试上传更清晰的图片。",
  };
  for (const key of Object.keys(IMAGE_REJECTION_NOTICES) as Array<
    keyof typeof IMAGE_REJECTION_NOTICES
  >) {
    if (key === imageError || matches(IMAGE_REJECTION_NOTICES[key])) {
      return {
        kind: "blocked",
        detail: zh
          ? `${imageReasons[key]}这条消息不会作为对话历史发送给 AI。`
          : IMAGE_REJECTION_NOTICES[key],
      };
    }
  }
  if (
    isPrivacyBlockError(original) ||
    matches(PRIVACY_BLOCK_NOTICE) ||
    matches(LEGACY_PRIVACY_BLOCK_NOTICE)
  ) {
    return {
      kind: "blocked",
      detail: zh
        ? "企业策略已阻止本次请求。这条消息不会作为对话历史发送给 AI。"
        : PRIVACY_BLOCK_NOTICE,
    };
  }
  const legacyLogin = matches(
    "Couldn't sign in to the AI service. Sign in again under Models in the OpenClaw app or run `openclaw configure`.",
  );
  if (
    matches(REQUEST_DENIED_NOTICE) ||
    (cause?.provider === "vllm" && cause.failoverReason === "auth" && legacyLogin)
  ) {
    return {
      kind: "denied",
      detail: zh
        ? "请检查当前账号的模型访问权限和企业隐私策略。若仅在开启脱敏后出现，请联系管理员核查请求时间和拒绝原因。"
        : "Check your account’s model access and organization policies. If this only happens with masking enabled, ask your administrator to check the denial at the time of the request.",
    };
  }
  if (
    legacyLogin ||
    matches(
      "The AI service isn't accepting your login. Sign in again under Models in the OpenClaw app or run `openclaw configure`.",
    )
  ) {
    return {
      kind: "login",
      detail: zh ? "请检查模型访问权限和登录状态。" : "Check your model access and sign-in status.",
    };
  }
  if (
    cause?.failoverReason === "server_error" &&
    (matches("The AI service is having trouble. Please try again in a moment.") ||
      /^502(?: Bad Gateway|: Bad Gateway)?$/iu.test(original))
  ) {
    return {
      kind: "server_error",
      detail: zh
        ? "模型服务暂时不可用。请稍后重试，重试前先检查已完成的操作。"
        : "The model service is temporarily unavailable. Check completed actions before retrying later.",
    };
  }
  return { kind: "other", detail: productErrorText(display, locale) };
}

/** Saved diagnostics still need the normal external-text redaction before display. */
export function formatRunFailure(value: string | null | undefined, locale: string, fallback = "") {
  const text = formatUiExternalText(value);
  return text ? serviceFailure(text, locale).detail : fallback;
}
