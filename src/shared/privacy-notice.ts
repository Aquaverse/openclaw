import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";

export type PrivacyNotice = {
  replacements: {
    source?: "body" | "attachment";
    type: string;
    original: string;
    surrogate: string;
  }[];
  omitted?: number;
};

export function parsePrivacyNotice(value: unknown): PrivacyNotice | undefined {
  const notice = asOptionalRecord(value);
  const entries = notice?.replacements;
  if (!Array.isArray(entries) || !entries.length || entries.length > 20) {
    return undefined;
  }
  const replacements: PrivacyNotice["replacements"] = [];
  for (const entry of entries) {
    const { source, type, original, surrogate } = asOptionalRecord(entry) ?? {};
    if (
      (source !== undefined && source !== "body" && source !== "attachment") ||
      typeof type !== "string" ||
      type.length > 64 ||
      typeof original !== "string" ||
      original.length > 2048 ||
      typeof surrogate !== "string" ||
      surrogate.length > 2048
    ) {
      return undefined;
    }
    replacements.push({ ...(source && { source }), type, original, surrogate });
  }
  const omitted = notice?.omitted;
  return {
    replacements,
    ...(typeof omitted === "number" && Number.isSafeInteger(omitted) && omitted > 0
      ? { omitted }
      : {}),
  };
}
