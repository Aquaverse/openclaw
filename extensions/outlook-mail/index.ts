import { definePluginEntry, type OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import {
  createOutlookOAuthOwner,
  deleteAllOutlookAccounts,
  deleteOutlookAccount,
  listOutlookAccounts,
  selectOutlookCredential,
} from "./src/oauth.js";
import { setOutlookActionPolicy } from "./src/policy.js";
import { registerOutlookMailTools } from "./src/tools.js";
import { OUTLOOK_ACTIONS, type OutlookAction, type OutlookActionDecision } from "./src/types.js";

const configSchema = {
  parse(value: unknown) {
    return value && typeof value === "object" ? value : {};
  },
};

function paramsRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringParam(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${name} is required`);
  }
  return value.trim();
}

function outlookAction(value: unknown): OutlookAction {
  if (typeof value === "string" && OUTLOOK_ACTIONS.some((action) => action === value)) {
    return value as OutlookAction;
  }
  throw new Error(`action must be one of: ${OUTLOOK_ACTIONS.join(", ")}`);
}

function decision(value: unknown): OutlookActionDecision {
  if (value === "allow" || value === "ask" || value === "deny") {
    return value;
  }
  throw new Error("decision must be allow, ask, or deny");
}

function registerGatewayMethods(api: OpenClawPluginApi) {
  const oauth = createOutlookOAuthOwner(api);
  api.registerGatewayMethod(
    "outlookMail.accounts.list",
    async ({ respond }) => respond(true, { accounts: await listOutlookAccounts(api) }),
    { scope: "operator.read", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "outlookMail.authorize.begin",
    async ({ params, respond }) => {
      const input = paramsRecord(params);
      respond(
        true,
        await oauth.begin(typeof input.accountId === "string" ? input.accountId : undefined),
      );
    },
    { scope: "operator.admin", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "outlookMail.authorize.status",
    ({ params, respond }) => {
      respond(true, oauth.status(stringParam(paramsRecord(params).flowId, "flowId")));
    },
    { scope: "operator.read", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "outlookMail.authorize.cancel",
    async ({ params, respond }) => {
      await oauth.cancel(stringParam(paramsRecord(params).flowId, "flowId"));
      respond(true, { cancelled: true });
    },
    { scope: "operator.admin", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "outlookMail.accounts.disconnect",
    async ({ params, respond }) => {
      await deleteOutlookAccount(api, stringParam(paramsRecord(params).accountId, "accountId"));
      respond(true, { disconnected: true });
    },
    { scope: "operator.admin", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "outlookMail.accounts.disconnectAll",
    async ({ respond }) => {
      await deleteAllOutlookAccounts(api);
      respond(true, { disconnected: true });
    },
    { scope: "operator.admin", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "outlookMail.policy.update",
    async ({ params, respond }) => {
      const input = paramsRecord(params);
      const accountId = stringParam(input.accountId, "accountId");
      await selectOutlookCredential(api, accountId);
      const actionPolicies = await setOutlookActionPolicy(
        api,
        accountId,
        outlookAction(input.action),
        decision(input.decision),
      );
      respond(true, { actionPolicies });
    },
    { scope: "operator.admin", profileAccess: "required" },
  );
}

export default definePluginEntry({
  id: "outlook-mail",
  name: "Outlook Mail",
  description: "Microsoft Outlook Mail OAuth connections and mail tools.",
  configSchema,
  register(api) {
    if (api.registrationMode !== "full" && api.registrationMode !== "tool-discovery") {
      return;
    }
    registerOutlookMailTools(api);
    if (api.registrationMode === "full") {
      registerGatewayMethods(api);
    }
  },
});
