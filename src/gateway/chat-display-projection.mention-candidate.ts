import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";

// Worker and Gateway must agree on which rows can require viewer-specific labels.
// This check only uses recorded facts, never loads plugins on the history worker.
export function channelMentionCandidate(value: unknown) {
  const message = asOptionalRecord(value);
  if (message?.role !== "user" || message.display === false) {
    return undefined;
  }
  const provenance = asOptionalRecord(message.provenance);
  const mentions = asOptionalRecord(message["__openclaw"])?.humanMentions;
  if (
    (provenance && provenance.kind !== "external_user") ||
    (Array.isArray(mentions) && mentions.length > 0)
  ) {
    return undefined;
  }
  return message;
}
