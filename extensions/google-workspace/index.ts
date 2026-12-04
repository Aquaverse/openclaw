import { definePluginEntry, type OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import {
  createGmailOAuthOwner,
  deleteAllGmailAccounts,
  deleteGmailAccount,
  listGmailAccounts,
  selectGmailCredential,
} from "./src/oauth.js";
import { setGmailActionPolicy } from "./src/policy.js";
import { registerGmailTools } from "./src/tools.js";
import type { GmailAction, GmailActionDecision } from "./src/types.js";

const configSchema = {
  parse(value: unknown) {
    return value && typeof value === "object" ? value : {};
  },
};

function stringParam(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${name} is required`);
  }
  return value.trim();
}

function paramsRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function gmailAction(value: unknown): GmailAction {
  if (value === "search" || value === "read" || value === "draft" || value === "send") {
    return value;
  }
  throw new Error("action must be search, read, draft, or send");
}

function gmailActionDecision(value: unknown): GmailActionDecision {
  if (value === "allow" || value === "ask" || value === "deny") {
    return value;
  }
  throw new Error("decision must be allow, ask, or deny");
}

function registerGatewayMethods(api: OpenClawPluginApi) {
  const oauth = createGmailOAuthOwner(api);
  api.registerGatewayMethod(
    "googleWorkspace.gmail.accounts.list",
    async ({ respond }) => respond(true, { accounts: await listGmailAccounts(api) }),
    { scope: "operator.read", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "googleWorkspace.gmail.authorize.begin",
    async ({ params, respond }) => {
      const input = paramsRecord(params);
      const permissions = Array.isArray(input.permissions)
        ? input.permissions.filter(
            (value): value is "read" | "send" | "manage" =>
              value === "read" || value === "send" || value === "manage",
          )
        : undefined;
      respond(
        true,
        await oauth.begin({
          ...(permissions?.length ? { permissions } : {}),
          ...(typeof input.accountId === "string" ? { accountId: input.accountId } : {}),
        }),
      );
    },
    { scope: "operator.admin", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "googleWorkspace.gmail.authorize.status",
    ({ params, respond }) => {
      const flowId = stringParam(paramsRecord(params).flowId, "flowId");
      respond(true, oauth.status(flowId));
    },
    { scope: "operator.read", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "googleWorkspace.gmail.authorize.cancel",
    async ({ params, respond }) => {
      await oauth.cancel(stringParam(paramsRecord(params).flowId, "flowId"));
      respond(true, { cancelled: true });
    },
    { scope: "operator.admin", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "googleWorkspace.gmail.accounts.disconnect",
    async ({ params, respond }) => {
      await deleteGmailAccount(api, stringParam(paramsRecord(params).accountId, "accountId"));
      respond(true, { disconnected: true });
    },
    { scope: "operator.admin", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "googleWorkspace.gmail.accounts.disconnectAll",
    async ({ respond }) => {
      await deleteAllGmailAccounts(api);
      respond(true, { disconnected: true });
    },
    { scope: "operator.admin", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "googleWorkspace.gmail.policy.update",
    async ({ params, respond }) => {
      const input = paramsRecord(params);
      const accountId = stringParam(input.accountId, "accountId");
      await selectGmailCredential(api, accountId);
      const actionPolicies = await setGmailActionPolicy(
        api,
        accountId,
        gmailAction(input.action),
        gmailActionDecision(input.decision),
      );
      respond(true, { actionPolicies });
    },
    { scope: "operator.admin", profileAccess: "required" },
  );
}

export default definePluginEntry({
  id: "google-workspace",
  name: "Google Workspace",
  description: "Google Workspace account connections and Gmail capabilities.",
  configSchema,
  register(api) {
    if (api.registrationMode !== "full" && api.registrationMode !== "tool-discovery") {
      return;
    }
    registerGmailTools(api);
    if (api.registrationMode === "tool-discovery") {
      return;
    }
    registerGatewayMethods(api);
  },
});
