import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import {
  DEFAULT_OUTLOOK_ACTION_POLICIES,
  OUTLOOK_ACTIONS,
  type OutlookAction,
  type OutlookActionDecision,
} from "./types.js";

const POLICY_NAMESPACE = "outlook-mail-action-policy-v1";
const MAX_POLICY_WRITE_ATTEMPTS = 4;

type OutlookActionPolicyRecord = {
  version: 1;
  decisions: Record<OutlookAction, OutlookActionDecision>;
  updatedAt: number;
};

function policyStore(api: OpenClawPluginApi) {
  return api.runtime.state.openKeyedStoreV2<OutlookActionPolicyRecord>({
    namespace: POLICY_NAMESPACE,
    maxEntries: 32,
    overflowPolicy: "reject-new",
  });
}

function isDecision(value: unknown): value is OutlookActionDecision {
  return value === "allow" || value === "ask" || value === "deny";
}

function projectDecisions(value: OutlookActionPolicyRecord | undefined) {
  return Object.fromEntries(
    OUTLOOK_ACTIONS.map((action) => [
      action,
      isDecision(value?.decisions?.[action])
        ? value.decisions[action]
        : DEFAULT_OUTLOOK_ACTION_POLICIES[action],
    ]),
  ) as Record<OutlookAction, OutlookActionDecision>;
}

export async function getOutlookActionPolicies(api: OpenClawPluginApi, accountId: string) {
  return projectDecisions(await policyStore(api).lookup(accountId));
}

export async function ensureOutlookActionPolicies(api: OpenClawPluginApi, accountId: string) {
  await policyStore(api).registerIfAbsent(accountId, {
    version: 1,
    decisions: { ...DEFAULT_OUTLOOK_ACTION_POLICIES },
    updatedAt: Date.now(),
  });
  return await getOutlookActionPolicies(api, accountId);
}

export async function setOutlookActionPolicy(
  api: OpenClawPluginApi,
  accountId: string,
  action: OutlookAction,
  decision: OutlookActionDecision,
) {
  const store = policyStore(api);
  let observed = await store.observe(accountId);
  for (let attempt = 0; attempt < MAX_POLICY_WRITE_ATTEMPTS; attempt += 1) {
    const decisions = { ...projectDecisions(observed.value), [action]: decision };
    const result = await store.compareAndApply(accountId, observed.comparison, {
      operation: "update",
      action: "set",
      value: { version: 1, decisions, updatedAt: Date.now() },
    });
    if (result.status !== "conflict") {
      return decisions;
    }
    observed = result.current;
  }
  throw new Error("The Outlook Mail action policy changed concurrently. Try again.");
}

export async function deleteOutlookActionPolicies(api: OpenClawPluginApi, accountId: string) {
  await policyStore(api).delete(accountId);
}

export async function deleteAllOutlookActionPolicies(api: OpenClawPluginApi) {
  await policyStore(api).clear();
}
