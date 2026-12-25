import { isRecord } from "@openclaw/normalization-core/record-coerce";
import {
  privacyBlockFromReasons,
  type PrivacyReason,
} from "../../packages/gateway-protocol/src/privacy-block.js";
import { createClientBlockMatcher, type ClientRuleset } from "../shared/askpepio-client-rules.js";
import { workspaceCatalogSession } from "./browser-login.js";
import { readClientRuleset } from "./client-ruleset.js";

// Visit decoded fields independently. Transport metadata and base64 image bytes are not text.
export function assertPayloadAllowed(payload: unknown, rules: ClientRuleset): void {
  if (
    !isRecord(payload) ||
    !(rules.categories.length || rules.keywords.length || rules.identifiers.length)
  ) {
    return;
  }
  const matches = createClientBlockMatcher(rules);
  const checked = new Set<string>();
  const categories = new Set<PrivacyReason["category"]>();
  function inspect(text: string) {
    if (!text || checked.has(text)) {
      return;
    }
    for (const category of matches(text)) {
      categories.add(category);
    }
    checked.add(text);
  }
  const seen = new WeakSet<object>();
  function fields(value: unknown) {
    if (value == null) {
      return;
    }
    if (typeof value === "string") {
      inspect(value);
      return;
    }
    const pending: unknown[] = [value];
    while (pending.length) {
      const item = pending.pop();
      if (typeof item === "string" || typeof item === "number") {
        inspect(String(item));
      } else if (item && typeof item === "object" && !seen.has(item)) {
        seen.add(item);
        if (Array.isArray(item)) {
          for (const part of item) {
            pending.push(part);
          }
        } else {
          for (const [key, child] of Object.entries(item)) {
            inspect(key);
            pending.push(child);
          }
        }
      }
    }
  }
  for (const message of Array.isArray(payload.messages) ? payload.messages : []) {
    if (!isRecord(message)) {
      continue;
    }
    const body = message.content;
    if (Array.isArray(body)) {
      let text = "";
      for (const part of body) {
        if (isRecord(part) && typeof part.text === "string") {
          text += part.text;
        } else {
          inspect(text);
          text = "";
          if (isRecord(part) && isRecord(part.file)) {
            fields(part.file.filename);
          }
        }
      }
      inspect(text);
    } else {
      fields(body);
    }
    fields(message.reasoning_content);
    fields(message.name);
    fields(message.tool_call_id);
    for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
      if (!isRecord(call) || !isRecord(call.function)) {
        continue;
      }
      fields(call.id);
      fields(call.function.name);
      const args = call.function.arguments;
      fields(args);
      if (typeof args === "string" && args.includes("\\")) {
        let decoded: unknown;
        try {
          decoded = JSON.parse(args);
        } catch {
          continue;
        }
        fields(decoded);
      }
    }
  }
  for (const tool of Array.isArray(payload.tools) ? payload.tools : []) {
    if (isRecord(tool) && isRecord(tool.function)) {
      fields(tool.function.name);
      fields(tool.function.description);
      fields(tool.function.parameters);
    }
  }
  if (categories.size) {
    const block = privacyBlockFromReasons(
      Array.from(categories, (category) => ({ source: "request", category })),
    );
    throw Object.assign(new Error("403 privacy_blocked"), {
      code: "privacy_blocked",
      error: { provider_specific_fields: { privacy_block: block } },
    });
  }
}

export async function checkWorkspacePayload(payload: unknown, agentId: string) {
  const session = workspaceCatalogSession();
  const proof = session?.owner.privacyProof;
  if (!session || !proof || session.owner.accountOrigin !== session.accounts) {
    return;
  }
  const rules = await readClientRuleset(session.accounts, session.owner.id, proof, agentId);
  const current = workspaceCatalogSession();
  if (
    current?.owner.id !== session.owner.id ||
    current.owner.privacyProof !== proof ||
    current.accounts !== session.accounts
  ) {
    throw new Error("403 privacy_blocked");
  }
  if (rules) {
    assertPayloadAllowed(payload, rules);
  }
}
