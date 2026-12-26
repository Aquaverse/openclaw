import type { SystemAgentChatQuestion } from "@openclaw/gateway-protocol";
import { normalizeNullableString as nonEmptyString } from "@openclaw/normalization-core/string-coerce";
import type { SchemaContract } from "../../../../packages/gateway-protocol/src/schema-contract.js";

export type CustodianStructuredQuestion = SchemaContract<
  Omit<SystemAgentChatQuestion, "isOther"> & { isOther: boolean }
>;

const shortcuts = new Map([
  ["gateway status", "custodian.quick.gatewayStatus"],
  ["talk to agent", "custodian.quick.talk"],
  ["audit", "custodian.quick.changes"],
  ["health", "custodian.quick.health"],
  ["setup", "custodian.quick.setup"],
  ["model setup", "custodian.quick.model"],
  ["doctor", "custodian.quick.config"],
  ["status", "custodian.quick.update"],
]);

export function displayCustodianQuestion(
  question: CustodianStructuredQuestion | null,
  translate: (key: string) => string,
) {
  if (question?.id !== "system-agent-quick-actions") {
    return question
      ? {
          ...question,
          options: question.options.map((option) => ({ ...option, value: option.label })),
        }
      : null;
  }
  // Operational restarts belong in settings. Preserve the original label as the action ID.
  const options = question.options
    .filter((option) => option.reply !== "restart gateway")
    .map((option) => {
      const key = shortcuts.get(option.reply ?? "");
      return Object.assign({}, option, {
        value: option.label,
        label: key ? translate(key) : option.label,
      });
    });
  return options.length
    ? {
        ...question,
        header: translate("custodian.quick.header"),
        question: translate("custodian.quick.prompt"),
        options,
      }
    : null;
}

/** Normalize display text; the Gateway owns the question and option contract. */
export function parseCustodianQuestion(
  value: SystemAgentChatQuestion | undefined,
): CustodianStructuredQuestion | null {
  if (!value) {
    return null;
  }
  const [id, header, question] = [value.id, value.header, value.question].map(nonEmptyString);
  if (!id || !header || !question) {
    return null;
  }
  const options: CustodianStructuredQuestion["options"] = [];
  for (const option of value.options) {
    const label = nonEmptyString(option.label);
    if (!label) {
      return null;
    }
    const [description, reply] = [option.description, option.reply].map(nonEmptyString);
    options.push({
      label,
      ...(description ? { description } : {}),
      ...(option.recommended === true ? { recommended: true } : {}),
      ...(reply ? { reply } : {}),
    });
  }
  return {
    id,
    header,
    question,
    options,
    isOther: value.isOther === true,
    ...(value.skipAction === "exit" ? { skipAction: "exit" as const } : {}),
  };
}
