import { z } from "zod";

/** A boolean applies to both sources. A named source is the only one opted in. */
export type PiiReplaceSelection = boolean | "body" | "attachments";

const category = z.enum([
  "EMAIL",
  "PHONE",
  "PERSON",
  "ID",
  "CARD",
  "ADDRESS",
  "IP",
  "ACCOUNT",
  "SECRET",
  "PUBLIC_KEY",
  "PRIVATE_KEY",
  "TERM",
]);

// Project only employee-visible settings, including inside the nested objects.
const policy = z
  .object({
    scope: z.enum(["user", "attachments", "all"]),
    policy_version: z.int().positive(),
    preferences: z.object({ body_opt_in: z.boolean(), attachment_opt_in: z.boolean() }),
    effective: z.object({ body: z.boolean(), attachment: z.boolean() }),
    rules: z.record(category, z.enum(["replace", "mask", "block", "off"])),
    has_mandatory_keywords: z.boolean(),
    has_block_rules: z.boolean(),
  })
  .refine(
    ({ scope, effective }) =>
      scope === "user" || (effective.attachment && (scope === "attachments" || effective.body)),
  );

export type AskPepioPrivacyPolicy = z.infer<typeof policy>;

export function parseAskPepioPrivacyPolicy(raw: unknown): AskPepioPrivacyPolicy | undefined {
  return policy.safeParse(raw).data;
}
