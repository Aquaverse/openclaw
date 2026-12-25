import { safeParseJsonRecord } from "@openclaw/normalization-core/json-coercion";
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { isPrivacyBlockError } from "../../packages/agent-core/src/harness/session/privacy-block.js";
import { readPrivacyBlock } from "../../packages/gateway-protocol/src/privacy-block.js";

export { isPrivacyBlockError };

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

export const PRIVACY_BLOCK_NOTICE =
  "Your organization blocked this request. This message won’t be sent to the AI as conversation history.";

export const REQUEST_DENIED_NOTICE =
  "The AI service denied this request. Check model access and organization policies.";
