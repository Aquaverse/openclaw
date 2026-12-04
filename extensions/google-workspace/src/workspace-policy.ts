import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import {
  DEFAULT_GOOGLE_WORKSPACE_ACTION_POLICY,
  GOOGLE_WORKSPACE_ACTIONS,
  type GoogleWorkspaceActionDecision,
  type GoogleWorkspaceService,
} from "./types.js";

const MAX_POLICY_WRITE_ATTEMPTS = 4;

type WorkspaceActionPolicyRecord = {
  version: 1;
  decisions: Record<string, GoogleWorkspaceActionDecision>;
  updatedAt: number;
};

const LEGACY_ACTION_FALLBACKS: Partial<Record<GoogleWorkspaceService, Record<string, string>>> = {
  drive: {
    createPrivateFiles: "manageFiles",
    createSharedFiles: "manageFiles",
    updatePrivateFiles: "manageFiles",
    updateSharedFiles: "manageFiles",
    trashFiles: "manageFiles",
    deleteFiles: "manageFiles",
  },
  sheets: {
    updatePrivateSpreadsheetValues: "editSpreadsheets",
    updateSharedSpreadsheetValues: "editSpreadsheets",
    editPrivateSpreadsheets: "editSpreadsheets",
    editSharedSpreadsheets: "editSpreadsheets",
    clearSpreadsheetValues: "editSpreadsheets",
  },
  docs: {
    editPrivateDocuments: "editDocuments",
    editSharedDocuments: "editDocuments",
  },
};

function policyStore(api: OpenClawPluginApi, service: GoogleWorkspaceService) {
  return api.runtime.state.openKeyedStoreV2<WorkspaceActionPolicyRecord>({
    namespace: `google-workspace-${service}-action-policy-v1`,
    maxEntries: 1,
    overflowPolicy: "reject-new",
  });
}

function isDecision(value: unknown): value is GoogleWorkspaceActionDecision {
  return value === "allow" || value === "ask" || value === "deny";
}

function projectDecisions(
  service: GoogleWorkspaceService,
  value: WorkspaceActionPolicyRecord | undefined,
): Record<string, GoogleWorkspaceActionDecision> {
  return Object.fromEntries(
    GOOGLE_WORKSPACE_ACTIONS[service].map((action) => {
      const saved = value?.decisions?.[action];
      const legacy = LEGACY_ACTION_FALLBACKS[service]?.[action];
      const savedLegacy = legacy ? value?.decisions?.[legacy] : undefined;
      const fallback = DEFAULT_GOOGLE_WORKSPACE_ACTION_POLICY[service][action];
      if (!isDecision(fallback)) {
        throw new Error(`Missing default ${service} action policy for ${action}`);
      }
      return [action, isDecision(saved) ? saved : isDecision(savedLegacy) ? savedLegacy : fallback];
    }),
  );
}

export async function getWorkspaceActionPolicies(
  api: OpenClawPluginApi,
  service: GoogleWorkspaceService,
): Promise<Record<string, GoogleWorkspaceActionDecision>> {
  return projectDecisions(service, await policyStore(api, service).lookup("primary"));
}

export async function ensureWorkspaceActionPolicies(
  api: OpenClawPluginApi,
  service: GoogleWorkspaceService,
): Promise<Record<string, GoogleWorkspaceActionDecision>> {
  const decisions = { ...DEFAULT_GOOGLE_WORKSPACE_ACTION_POLICY[service] };
  await policyStore(api, service).registerIfAbsent("primary", {
    version: 1,
    decisions,
    updatedAt: Date.now(),
  });
  return await getWorkspaceActionPolicies(api, service);
}

export async function setWorkspaceActionPolicy(
  api: OpenClawPluginApi,
  service: GoogleWorkspaceService,
  action: string,
  decision: GoogleWorkspaceActionDecision,
): Promise<Record<string, GoogleWorkspaceActionDecision>> {
  if (!GOOGLE_WORKSPACE_ACTIONS[service].some((candidate) => candidate === action)) {
    throw new Error(`Unsupported ${service} action: ${action}`);
  }
  const store = policyStore(api, service);
  let observed = await store.observe("primary");
  for (let attempt = 0; attempt < MAX_POLICY_WRITE_ATTEMPTS; attempt += 1) {
    const decisions = { ...projectDecisions(service, observed.value), [action]: decision };
    const result = await store.compareAndApply("primary", observed.comparison, {
      operation: "update",
      action: "set",
      value: { version: 1, decisions, updatedAt: Date.now() },
    });
    if (result.status !== "conflict") {
      return decisions;
    }
    observed = result.current;
  }
  throw new Error(`The ${service} action policy changed concurrently. Try again.`);
}

export async function deleteWorkspaceActionPolicies(
  api: OpenClawPluginApi,
  service: GoogleWorkspaceService,
): Promise<void> {
  await policyStore(api, service).clear();
}
