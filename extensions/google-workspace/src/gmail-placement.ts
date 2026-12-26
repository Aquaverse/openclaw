import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { gmailApiJson } from "./oauth.js";
import { getGmailActionPolicies } from "./policy.js";
import { GMAIL_PERMISSION_SCOPES, type GmailCredential } from "./types.js";

/** Import and untrash do not guarantee inbox delivery. Only report labels Gmail returned. */
export function gmailPlacement(message: Record<string, unknown>) {
  const labels = message.labelIds;
  let location = "unknown";
  if (Array.isArray(labels) && labels.every((label) => typeof label === "string" && label.trim())) {
    const systemLabel = ["TRASH", "SPAM", "INBOX"].find((label) => labels.includes(label));
    location = systemLabel?.toLowerCase() ?? "outside_inbox";
  }
  return { ...message, location, inboxConfirmed: location === "inbox" };
}

// A successful write may return only an ID. A failed read must never replay that write.
export async function verifyGmailPlacement(
  api: OpenClawPluginApi,
  credential: GmailCredential,
  message: Record<string, unknown>,
) {
  const placement = gmailPlacement(message);
  const id = message.id;
  if (
    placement.location !== "unknown" ||
    typeof id !== "string" ||
    !id ||
    !GMAIL_PERMISSION_SCOPES.read.every((scope) => credential.scopes.includes(scope))
  ) {
    return placement;
  }
  try {
    if ((await getGmailActionPolicies(api, credential.accountId)).read !== "allow") {
      return placement;
    }
    const metadata = await gmailApiJson<Record<string, unknown>>({
      accessToken: credential.accessToken,
      method: "GET",
      path: `users/me/messages/${encodeURIComponent(id)}?format=minimal&fields=id,labelIds`,
      auditContext: "google-workspace.gmail.placement",
    });
    if (metadata.id === id) {
      return gmailPlacement({ ...message, labelIds: metadata.labelIds });
    }
  } catch {
    // The original response still identifies the completed operation.
  }
  return placement;
}
