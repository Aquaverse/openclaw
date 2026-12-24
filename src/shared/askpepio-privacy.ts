import { z } from "zod";

/** A boolean applies to both sources. A named source is the only one opted in. */
export type PiiReplaceSelection = boolean | "body" | "attachments";

const action = z.enum(["replace", "mask", "block", "off"]);
const category = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
const ruleMap = z.record(category, action);
const baseRules = z.object({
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
    rules: ruleMap,
    additional_rules: ruleMap.optional(),
    extended_rules: ruleMap.optional(),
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
  const { rules: inline, additional_rules, extended_rules, ...summary } = parsed;
  const rules = baseRules.safeParse(inline).data;
  if (!rules) {
    return undefined;
  }
  // Freeze both legacy maps. New categories never enter a strict older client's maps.
  const additional: z.infer<typeof ruleMap> = {};
  const extended: z.infer<typeof ruleMap> = {};
  for (const source of [inline, additional_rules, extended_rules]) {
    for (const [key, value] of Object.entries(source ?? {})) {
      if (Object.hasOwn(rules, key)) {
        if (source !== inline) {
          return undefined;
        }
        continue;
      }
      const target = key === "ORGANIZATION" || key === "DATE_OF_BIRTH" ? additional : extended;
      if (target[key] !== undefined && target[key] !== value) {
        return undefined;
      }
      target[key] = value;
    }
  }
  return {
    ...summary,
    rules,
    ...(Object.keys(additional).length && { additional_rules: additional }),
    ...(Object.keys(extended).length && { extended_rules: extended }),
  };
}
