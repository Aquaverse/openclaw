import { asOptionalObjectRecord } from "@openclaw/normalization-core/record-coerce";
import {
  privacyBlockFromReasons,
  type PrivacyReason,
} from "../../../../packages/gateway-protocol/src/privacy-block.ts";
import type { createClientBlockMatcher } from "../../../../src/shared/askpepio-client-rules.ts";
import { base64ToBytes } from "../bytes-base64.ts";
import { isTextAttachment } from "../media-file-extension.ts";
import { showToast } from "../toast.ts";
import { privacyBlockText } from "./privacy-block-text.ts";

export function hasWorkspacePrivacy(): boolean {
  return (
    typeof document !== "undefined" && document.documentElement.dataset.askpepioAccount === "true"
  );
}

async function readRuleset(agentId: string) {
  try {
    const response = await fetch(
      `/__askpepio/privacy/ruleset?agent_id=${encodeURIComponent(agentId)}`,
      {
        credentials: "same-origin",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(6000),
      },
    );
    if (response.status !== 200) {
      return undefined;
    }
    const { parseClientRuleset, createClientBlockMatcher } =
      await import("../../../../src/shared/askpepio-client-rules.ts");
    const rules = parseClientRuleset(await response.json());
    if (rules && (rules.categories.length || rules.keywords.length || rules.identifiers.length)) {
      return createClientBlockMatcher(rules);
    }
  } catch {
    // A failed preflight cannot authorize a request. Gateway review is still mandatory.
  }
  return undefined;
}

function blockedFile(value: unknown, matches: ReturnType<typeof createClientBlockMatcher>) {
  const file = asOptionalObjectRecord(value);
  const name = typeof file?.fileName === "string" ? file.fileName : "";
  const categories = name ? matches(name) : [];
  const mime = typeof file?.mimeType === "string" ? file.mimeType : "";
  if (typeof file?.content !== "string" || !isTextAttachment(mime, name)) {
    return categories;
  }
  const bytes = base64ToBytes(file.content);
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  return [...categories, ...matches(new TextDecoder(encoding).decode(bytes))];
}

export async function allowWorkspaceSubmission(
  agentId: string | undefined,
  message: string,
  attachments: readonly unknown[] | undefined,
  current: () => boolean,
) {
  const matches = await readRuleset(agentId || "main");
  if (!current()) {
    return false;
  }
  if (!matches) {
    return true;
  }
  const reasons: PrivacyReason[] = matches(message).map((category) => ({
    source: "body",
    category,
  }));
  for (const file of attachments ?? []) {
    for (const category of blockedFile(file, matches)) {
      reasons.push({ source: "attachment", category });
    }
  }
  const block = privacyBlockFromReasons(reasons);
  if (block) {
    showToast({ severity: "error", message: privacyBlockText(block) });
    return false;
  }
  return true;
}
