import { definePluginEntry, type OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { registerGoogleDriveTools } from "./src/drive-tools.js";
import {
  createGmailOAuthOwner,
  deleteAllGmailAccounts,
  deleteGmailAccount,
  listGmailAccounts,
  selectGmailCredential,
} from "./src/oauth.js";
import { setGmailActionPolicy } from "./src/policy.js";
import { registerGmailTools } from "./src/tools.js";
import {
  GMAIL_ACTIONS,
  GOOGLE_WORKSPACE_ACTIONS,
  type GmailAction,
  type GmailActionDecision,
  type GoogleWorkspaceService,
} from "./src/types.js";
import {
  createWorkspaceOAuthOwner,
  disconnectWorkspaceService,
  getWorkspaceConnection,
} from "./src/workspace-oauth.js";
import { setWorkspaceActionPolicy } from "./src/workspace-policy.js";
import { registerGoogleSheetsAndDocsTools } from "./src/workspace-read-tools.js";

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
  if (typeof value === "string" && GMAIL_ACTIONS.some((action) => action === value)) {
    return value as GmailAction;
  }
  throw new Error(`action must be one of: ${GMAIL_ACTIONS.join(", ")}`);
}

function gmailActionDecision(value: unknown): GmailActionDecision {
  if (value === "allow" || value === "ask" || value === "deny") {
    return value;
  }
  throw new Error("decision must be allow, ask, or deny");
}

function workspaceService(value: unknown): GoogleWorkspaceService {
  if (value === "drive" || value === "sheets" || value === "docs") {
    return value;
  }
  throw new Error("service must be drive, sheets, or docs");
}

function registerGatewayMethods(api: OpenClawPluginApi) {
  const oauth = createGmailOAuthOwner(api);
  const workspaceOAuth = createWorkspaceOAuthOwner(api);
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
            (value): value is "read" | "send" | "manage" | "import" =>
              value === "read" || value === "send" || value === "manage" || value === "import",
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
  api.registerGatewayMethod(
    "googleWorkspace.services.get",
    async ({ respond }) => {
      respond(true, {
        connections: Object.fromEntries(
          await Promise.all(
            (["drive", "sheets", "docs"] as const).map(async (service) => [
              service,
              await getWorkspaceConnection(api, service),
            ]),
          ),
        ),
      });
    },
    { scope: "operator.read", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "googleWorkspace.services.authorize.begin",
    async ({ params, respond }) => {
      respond(true, await workspaceOAuth.begin(workspaceService(paramsRecord(params).service)));
    },
    { scope: "operator.admin", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "googleWorkspace.services.authorize.status",
    ({ params, respond }) => {
      respond(true, workspaceOAuth.status(stringParam(paramsRecord(params).flowId, "flowId")));
    },
    { scope: "operator.read", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "googleWorkspace.services.authorize.cancel",
    async ({ params, respond }) => {
      await workspaceOAuth.cancel(stringParam(paramsRecord(params).flowId, "flowId"));
      respond(true, { cancelled: true });
    },
    { scope: "operator.admin", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "googleWorkspace.services.disconnect",
    async ({ params, respond }) => {
      await disconnectWorkspaceService(api, workspaceService(paramsRecord(params).service));
      respond(true, { disconnected: true });
    },
    { scope: "operator.admin", profileAccess: "required" },
  );
  api.registerGatewayMethod(
    "googleWorkspace.services.policy.update",
    async ({ params, respond }) => {
      const input = paramsRecord(params);
      const service = workspaceService(input.service);
      const action = stringParam(input.action, "action");
      if (!GOOGLE_WORKSPACE_ACTIONS[service].some((candidate) => candidate === action)) {
        throw new Error(`Unsupported ${service} action: ${action}`);
      }
      if (!(await getWorkspaceConnection(api, service))) {
        throw new Error(`${service} is not connected`);
      }
      const actionPolicies = await setWorkspaceActionPolicy(
        api,
        service,
        action,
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
  description: "Google Workspace connections for Gmail, Drive, Sheets, and Docs.",
  configSchema,
  register(api) {
    if (api.registrationMode !== "full" && api.registrationMode !== "tool-discovery") {
      return;
    }
    registerGmailTools(api);
    registerGoogleDriveTools(api);
    registerGoogleSheetsAndDocsTools(api);
    if (api.registrationMode === "tool-discovery") {
      return;
    }
    registerGatewayMethods(api);
  },
});
