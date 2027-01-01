import { safeParseJsonRecord } from "@openclaw/normalization-core/json-coercion";
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import {
  imageRejection,
  isPrivacyBlockError,
} from "../../packages/agent-core/src/harness/session/privacy-block.js";
import { readPrivacyBlock } from "../../packages/gateway-protocol/src/privacy-block.js";

export { imageRejection, isPrivacyBlockError };

const historyNotice = "This message won’t be sent to the AI as conversation history.";
export const IMAGE_REJECTION_NOTICES = {
  attachment_credential: `The image contains sign-in credentials. Remove them before uploading again. ${historyNotice}`,
  no_image_text: `No text was detected in the image for the privacy check. Try a clearer image. ${historyNotice}`,
  invalid_image_text: `The image text could not be verified. Try a clearer image. ${historyNotice}`,
} as const;

export function providerPrivacyBlock(message: {
  errorCode?: string;
  errorMessage?: string;
  errorBody?: string;
}) {
  if (!isPrivacyBlockError(message.errorMessage, message.errorCode) || !message.errorBody) {
    return undefined;
  }
  const body = safeParseJsonRecord(message.errorBody);
  const error = asOptionalRecord(body?.error) ?? body;
  return readPrivacyBlock(asOptionalRecord(error?.provider_specific_fields)?.privacy_block);
}

export const LEGACY_PRIVACY_BLOCK_NOTICE =
  "Your organization blocked this request. Check the message and attachments before trying again.";

export const PRIVACY_BLOCK_NOTICE = `Your organization blocked this request. ${historyNotice}`;

export const MODEL_ACCESS_DENIED_NOTICE =
  "This account cannot use the selected model. Refresh the model list and select an available model, or ask your administrator for access.";
export const REQUEST_DENIED_NOTICE =
  "The AI service denied this request. Check model access and organization policies.";

// A failed check or a size limit does not establish a policy violation. Keep
// these presentation-only reasons separate from the history exclusion rule.
export const ATTACHMENT_CHECK_NOTICES = {
  privacy_detector_unavailable:
    "The privacy check is temporarily unavailable. Check completed actions before retrying later.",
  too_many_parts:
    "This conversation has too many content parts or attachments. Send smaller batches or start a new chat.",
  attachment_analysis_failed:
    "The attachment privacy check could not finish. Check completed actions before retrying later or replacing the attachment.",
} as const;

export function attachmentCheckFailure(raw: unknown, code?: unknown) {
  const text =
    typeof raw === "string"
      ? raw
          .trim()
          .replace(/^⚠️?\s*/u, "")
          .replaceAll("\\_", "_")
      : "";
  const http = /^(?:HTTP )?(422|503):? (\w+)(?:; Retry-After: \d+ seconds)?$/u.exec(text);
  for (const [status, reason] of [
    [422, "too_many_parts"],
    [503, "attachment_analysis_failed"],
    [503, "privacy_detector_unavailable"],
  ] as const) {
    if (
      code === reason ||
      text === ATTACHMENT_CHECK_NOTICES[reason] ||
      text === "LLM request rejected: " + reason ||
      (http?.[1] === String(status) && http[2] === reason) ||
      ((code === status || code === String(status)) && text === reason)
    ) {
      return reason;
    }
  }
  return undefined;
}

export function privacyCheckNotice(raw: unknown, code?: unknown) {
  const failure = attachmentCheckFailure(raw, code);
  if (failure) {
    return ATTACHMENT_CHECK_NOTICES[failure];
  }
  const reason = imageRejection(raw, code);
  if (reason) {
    return IMAGE_REJECTION_NOTICES[reason];
  }
  if (isPrivacyBlockError(raw, code) || raw === PRIVACY_BLOCK_NOTICE) {
    return PRIVACY_BLOCK_NOTICE;
  }
  return Object.values(IMAGE_REJECTION_NOTICES).find((notice) => notice === raw);
}
