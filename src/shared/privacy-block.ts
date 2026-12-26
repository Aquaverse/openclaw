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

export function privacyBlockNotice(raw: unknown, code?: unknown) {
  const reason = imageRejection(raw, code);
  if (reason) {
    return IMAGE_REJECTION_NOTICES[reason];
  }
  if (isPrivacyBlockError(raw, code) || raw === PRIVACY_BLOCK_NOTICE) {
    return PRIVACY_BLOCK_NOTICE;
  }
  return Object.values(IMAGE_REJECTION_NOTICES).find((notice) => notice === raw);
}
