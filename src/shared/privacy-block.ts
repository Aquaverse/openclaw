/** LiteLLM's managed gateway returns this exact 403 message for a blocked request. */
export function isPrivacyBlockError(raw: unknown): boolean {
  return typeof raw === "string" && /^(?:HTTP )?403:? privacy_blocked$/u.test(raw.trim());
}

export const PRIVACY_BLOCK_NOTICE =
  "Your organization blocked this request. Check the message and attachments before trying again.";
