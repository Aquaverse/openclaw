import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import {
  DEFAULT_GMAIL_ACTION_POLICIES,
  GMAIL_ACTIONS,
  type GmailAction,
  type GmailActionDecision,
} from "./types.js";

const POLICY_NAMESPACE = "gmail-action-policy-v1";
const MAX_POLICY_WRITE_ATTEMPTS = 4;

type GmailActionPolicyRecord = {
  version: 1;
  decisions: Record<GmailAction, GmailActionDecision>;
  updatedAt: number;
};

function policyStore(api: OpenClawPluginApi) {
  return api.runtime.state.openKeyedStoreV2<GmailActionPolicyRecord>({
    namespace: POLICY_NAMESPACE,
    maxEntries: 32,
    overflowPolicy: "reject-new",
  });
}

function isDecision(value: unknown): value is GmailActionDecision {
  return value === "allow" || value === "ask" || value === "deny";
}

function projectDecisions(value: GmailActionPolicyRecord | undefined) {
  return Object.fromEntries(
    GMAIL_ACTIONS.map((action) => [
      action,
      isDecision(value?.decisions?.[action])
        ? value.decisions[action]
        : DEFAULT_GMAIL_ACTION_POLICIES[action],
    ]),
  ) as Record<GmailAction, GmailActionDecision>;
}

export async function getGmailActionPolicies(
  api: OpenClawPluginApi,
  accountId: string,
): Promise<Record<GmailAction, GmailActionDecision>> {
  return projectDecisions(await policyStore(api).lookup(accountId));
}

export async function ensureGmailActionPolicies(
  api: OpenClawPluginApi,
  accountId: string,
): Promise<Record<GmailAction, GmailActionDecision>> {
  const decisions = { ...DEFAULT_GMAIL_ACTION_POLICIES };
  await policyStore(api).registerIfAbsent(accountId, {
    version: 1,
    decisions,
    updatedAt: Date.now(),
  });
  return await getGmailActionPolicies(api, accountId);
}

export async function setGmailActionPolicy(
  api: OpenClawPluginApi,
  accountId: string,
  action: GmailAction,
  decision: GmailActionDecision,
): Promise<Record<GmailAction, GmailActionDecision>> {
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
  throw new Error("The Gmail action policy changed concurrently. Try again.");
}

export async function deleteGmailActionPolicies(
  api: OpenClawPluginApi,
  accountId: string,
): Promise<void> {
  await policyStore(api).delete(accountId);
}

export async function deleteAllGmailActionPolicies(api: OpenClawPluginApi): Promise<void> {
  await policyStore(api).clear();
}
