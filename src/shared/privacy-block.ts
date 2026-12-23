/** LiteLLM's managed gateway returns this exact 403 message for a blocked request. */
export function isPrivacyBlockError(raw: unknown): boolean {
  // projectProviderError may append the SDK retry hint even for a terminal denial.
  return (
    typeof raw === "string" &&
    /^(?:HTTP )?403:? privacy_blocked(?:; Retry-After: \d+ seconds)?$/u.test(raw.trim())
  );
}

export const PRIVACY_BLOCK_NOTICE =
  "Your organization blocked this request. Check the message and attachments before trying again.";

export const REQUEST_DENIED_NOTICE =
  "The AI service denied this request. Check model access and organization policies.";
