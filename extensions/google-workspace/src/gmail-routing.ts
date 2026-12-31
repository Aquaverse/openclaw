import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { listGmailCredentials } from "./oauth.js";
import { getGmailActionPolicies } from "./policy.js";
import {
  DEFAULT_GMAIL_ACTION_POLICIES,
  GMAIL_PERMISSION_SCOPES,
  type GmailCredential,
} from "./types.js";

const routes = [
  { legacy: "gmail_message_get", native: "gmail_read", permission: "read" },
  { legacy: "gmail_message_send", native: "gmail_send", permission: "send" },
] as const;

function granted(credential: GmailCredential, route: (typeof routes)[number]) {
  return GMAIL_PERMISSION_SCOPES[route.permission].every((scope) =>
    credential.scopes.includes(scope),
  );
}

export function registerGmailRouting(api: OpenClawPluginApi) {
  api.on(
    "before_prompt_build",
    async (_event, context) => {
      const authority = context.toolAuthority;
      const available = routes.filter(
        (route) => authority?.allows(route.legacy) && authority.allows(route.native),
      );
      if (!available.length) {
        return;
      }
      const accounts = await listGmailCredentials(api);
      const preferred = available.filter((route) =>
        accounts.some((account) => granted(account, route)),
      );
      if (preferred.length) {
        return {
          prependContext: `For connected Gmail accounts with the matching grant, use ${preferred.map((route) => route.native + " instead of " + route.legacy).join("; ")}. Never switch accounts or retry a denied or attempted send via another tool.`,
        };
      }
      return undefined;
    },
    { requiresToolAuthority: true },
  );
}

// Stale tool calls must return through the native tool's own schema, approval
// and execution path. Never forward a send or replay it after an error.
export async function checkLegacyGmailRoute(
  api: OpenClawPluginApi,
  name: string,
  selector: unknown,
  cron: boolean,
) {
  const route = routes.find((item) => item.legacy === name);
  if (!route) {
    return;
  }
  const key = typeof selector === "string" ? selector.trim().toLowerCase() : "";
  const accounts = (await listGmailCredentials(api)).filter(
    (account) => !key || account.email.toLowerCase() === key || account.accountId === key,
  );
  if (accounts.length > 1) {
    return {
      block: true,
      blockReason: "Use gmail_accounts and specify the Gmail account before choosing a mail tool.",
    };
  }
  const account = accounts[0];
  if (account && granted(account, route)) {
    return {
      block: true,
      blockReason: `Use ${route.native} for the connected Gmail account. Verify the account with gmail_accounts if needed. No legacy operation was performed.`,
    };
  }
  const policies = account
    ? await getGmailActionPolicies(api, account.accountId)
    : DEFAULT_GMAIL_ACTION_POLICIES;
  const decision = policies[route.permission];
  if (decision === "deny") {
    return { block: true, blockReason: "This Gmail action is denied in Apps & connections." };
  }
  return decision === "ask" && !cron ? route.permission : undefined;
}
