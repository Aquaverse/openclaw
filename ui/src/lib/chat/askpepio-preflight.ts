import { asOptionalObjectRecord } from "@openclaw/normalization-core/record-coerce";
import { t } from "../../i18n/index.ts";
import { registerModelControlsEnglish } from "../../i18n/locales/en-model-controls.ts";
import { base64ToBytes } from "../bytes-base64.ts";
import { isTextAttachment } from "../media-file-extension.ts";
import { showToast } from "../toast.ts";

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

function blockedFile(value: unknown, matches: (text: string) => boolean) {
  const file = asOptionalObjectRecord(value);
  const name = typeof file?.fileName === "string" ? file.fileName : "";
  if (name && matches(name)) {
    return true;
  }
  const mime = typeof file?.mimeType === "string" ? file.mimeType : "";
  if (typeof file?.content !== "string" || !isTextAttachment(mime, name)) {
    return false;
  }
  const bytes = base64ToBytes(file.content);
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  return matches(new TextDecoder(encoding).decode(bytes));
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
  if (matches && (matches(message) || attachments?.some((file) => blockedFile(file, matches)))) {
    registerModelControlsEnglish();
    showToast({ severity: "error", message: t("chat.modelControls.privacy.blocked") });
    return false;
  }
  return true;
}
