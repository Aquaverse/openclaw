import { z } from "zod";

/** A boolean applies to both sources. A named source is the only one opted in. */
export type PiiReplaceSelection = boolean | "body" | "attachments";

const action = z.enum(["replace", "mask", "block", "off"]);
const additionalRules = z.strictObject({
  ORGANIZATION: action.optional(),
  DATE_OF_BIRTH: action.optional(),
});
const rules = additionalRules.extend({
  EMAIL: action,
  PHONE: action,
  PERSON: action,
  ID: action,
  CARD: action,
  ADDRESS: action,
  IP: action,
  ACCOUNT: action,
  SECRET: action,
  PUBLIC_KEY: action,
  PRIVATE_KEY: action,
  TERM: action,
});

// Project only employee-visible settings, including inside the nested objects.
const policy = z
  .object({
    scope: z.enum(["user", "attachments", "all"]),
    policy_version: z.int().positive(),
    preferences: z.object({ body_opt_in: z.boolean(), attachment_opt_in: z.boolean() }),
    effective: z.object({ body: z.boolean(), attachment: z.boolean() }),
    rules,
    additional_rules: additionalRules.optional(),
    has_mandatory_keywords: z.boolean(),
    has_block_rules: z.boolean(),
  })
  .refine(
    ({ scope, effective }) =>
      scope === "user" || (effective.attachment && (scope === "attachments" || effective.body)),
  );

export type AskPepioPrivacyPolicy = z.infer<typeof policy>;

export function parseAskPepioPrivacyPolicy(raw: unknown): AskPepioPrivacyPolicy | undefined {
  const parsed = policy.safeParse(raw).data;
  if (!parsed) {
    return undefined;
  }
  // Accept both account-service formats. Older clients require exactly 12 keys in rules.
  for (const key of additionalRules.keyof().options) {
    const inline = parsed.rules[key];
    if (inline === undefined) {
      continue;
    }
    const extra = (parsed.additional_rules ??= {});
    if (extra[key] !== undefined && extra[key] !== inline) {
      return undefined;
    }
    extra[key] = inline;
    delete parsed.rules[key];
  }
  return parsed;
}
