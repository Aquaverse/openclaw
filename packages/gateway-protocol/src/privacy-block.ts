import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";

export const privacyBlockSources = ["body", "attachment", "request"] as const;
export const privacyBlockCategories = [
  "EMAIL",
  "PHONE",
  "PERSON",
  "ID",
  "CARD",
  "ADDRESS",
  "IP",
  "SECRET",
  "ACCOUNT",
  "PUBLIC_KEY",
  "PRIVATE_KEY",
  "TERM",
  "ORGANIZATION",
  "DATE_OF_BIRTH",
  "WECHAT_ID",
  "US_BANK_NUMBER",
  "US_DRIVER_LICENSE",
  "US_SSN",
  "DE_TAX_ID",
  "DE_SV_NUMBER",
  "IBAN_CODE",
  "OTHER_IP",
] as const;

export const maxPrivacyReasons = privacyBlockSources.length * privacyBlockCategories.length;

export type PrivacyReason = {
  source: (typeof privacyBlockSources)[number];
  category: (typeof privacyBlockCategories)[number];
};

export type PrivacyBlock = { reasons: PrivacyReason[] };

export function privacyBlockFromReasons(
  reasons: Iterable<PrivacyReason>,
): PrivacyBlock | undefined {
  const unique = new Map<string, PrivacyReason>();
  for (const reason of reasons) {
    unique.set(reason.source + ":" + reason.category, reason);
  }
  return unique.size ? { reasons: [...unique.values()] } : undefined;
}

function readReason(value: unknown): PrivacyReason | undefined {
  const record = asOptionalRecord(value);
  if (!record) {
    return undefined;
  }
  const source = privacyBlockSources.find((item) => item === record.source);
  const category = privacyBlockCategories.find((item) => item === record.category);
  return source && category ? { source, category } : undefined;
}

export function readPrivacyBlock(value: unknown): PrivacyBlock | undefined {
  const list = asOptionalRecord(value)?.reasons;
  if (!Array.isArray(list)) {
    return undefined;
  }
  return privacyBlockFromReasons(
    list
      .slice(0, maxPrivacyReasons)
      .map(readReason)
      .filter((reason) => reason !== undefined),
  );
}
