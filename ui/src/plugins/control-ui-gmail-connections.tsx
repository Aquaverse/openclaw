import { createMemo, createSignal, For, Show } from "solid-js";
import { hasNativeExternalLink, postNativeExternalLink } from "../app/native-link-routing.ts";
import { Icon } from "../components/solid/icon.tsx";
import { InlineAlert } from "../components/solid/inline-alert.tsx";
import { formatUiError } from "../lib/format-error.ts";
import { canCallGatewayMethod } from "../lib/gateway-methods.ts";
import {
  openExternalUrlSafe,
  reserveExternalWindowForDeferredNavigation,
} from "../lib/open-external-url.ts";
import { useApplication } from "../lib/reactive/context.ts";
import { ConnectedCard } from "./control-ui-apps-connections-presentation.tsx";
import {
  GoogleConsent,
  googleAuthorizationFailure,
  type GoogleConsentState,
  type GoogleConsentCopy,
} from "./control-ui-google-consent.tsx";

export type GmailAccount = {
  refreshFailed?: boolean;
  accountId: string;
  email: string;
  connectedAt: number;
  updatedAt: number;
  permissions: { read: boolean; send: boolean; manage: boolean; import: boolean };
  actionPolicies: Record<GmailAction, GmailActionDecision>;
};

type GmailAction =
  | "accessDrafts"
  | "accessLabels"
  | "search"
  | "read"
  | "draft"
  | "manageLabels"
  | "markRead"
  | "import"
  | "send"
  | "trash";
type GmailActionDecision = "allow" | "ask" | "deny";
type GmailPermission = "read" | "send" | "manage" | "import";

type GmailOAuthFlow = {
  flowId: string;
  state: "pending" | "connected" | "failed" | "cancelled";
  account?: GmailAccount;
  error?: string;
};

export type GmailConnectionsCopy = GoogleConsentCopy & {
  gmail: string;
  gmailDescription: string;
  gmailAddAccount: string;
  gmailPermissionsDescription: string;
  gmailReadPermissions: string;
  gmailWritePermissions: string;
  gmailAccessDraftsAction: string;
  gmailAccessLabelsAction: string;
  gmailSearchAction: string;
  gmailReadAction: string;
  gmailDraftAction: string;
  gmailManageLabelsAction: string;
  gmailMarkReadAction: string;
  gmailImportAction: string;
  gmailSendAction: string;
  gmailTrashAction: string;
  gmailPolicyAllow: string;
  gmailPolicyAsk: string;
  gmailPolicyDeny: string;
  gmailExecutionPolicy: string;
  gmailGoogleAccess: string;
  googleRefreshFailed: string;
  gmailAuthorized: string;
  gmailNeedsAdditionalAccess: string;
  gmailAddAccess: string;
  disconnectAll: string;
  disconnect: string;
};

export const emptyGmailConnectionsCopy: GmailConnectionsCopy = {
  gmail: "",
  gmailDescription: "",
  gmailAddAccount: "",
  gmailPermissionsDescription: "",
  gmailReadPermissions: "",
  gmailWritePermissions: "",
  gmailAccessDraftsAction: "",
  gmailAccessLabelsAction: "",
  gmailSearchAction: "",
  gmailReadAction: "",
  gmailDraftAction: "",
  gmailManageLabelsAction: "",
  gmailMarkReadAction: "",
  gmailImportAction: "",
  gmailSendAction: "",
  gmailTrashAction: "",
  gmailPolicyAllow: "",
  gmailPolicyAsk: "",
  gmailPolicyDeny: "",
  gmailExecutionPolicy: "",
  gmailGoogleAccess: "",
  googleRefreshFailed: "",
  gmailAuthorized: "",
  gmailNeedsAdditionalAccess: "",
  gmailAddAccess: "",
  googleFirstHint: "",
  googleMoreHint: "",
  googleSharedGrant: "",
  googleWaiting: "",
  googleCancel: "",
  googleSkipped: "",
  googleExpired: "",
  disconnectAll: "",
  disconnect: "",
};

export function createGmailConnectionsController(notConnected: () => string) {
  const context = useApplication();
  const [selectedAccountId, setSelectedAccountId] = createSignal<string | null>(null);
  const [supplement, setSupplement] = createSignal(false);
  const [accounts, setAccounts] = createSignal<GmailAccount[]>([]);
  const [consent, setConsent] = createSignal<GoogleConsentState>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let active = true;
  let readId = 0;
  let authorizationGeneration = 0;
  let authorizationWindow: Window | null = null;
  let pendingFlowId: string | null = null;

  const available = () =>
    canCallGatewayMethod(
      context.gateway.snapshot,
      "googleWorkspace.gmail.accounts.list",
      "operator.read",
    );
  const refresh = async () => {
    const currentReadId = ++readId;
    const snapshot = context.gateway.snapshot;
    const client = snapshot.client;
    if (!client || !available()) {
      if (active && currentReadId === readId) {
        setAccounts([]);
      }
      return;
    }
    try {
      const result = await client.request<{ accounts: GmailAccount[] }>(
        "googleWorkspace.gmail.accounts.list",
        {},
      );
      if (active && currentReadId === readId) {
        setAccounts(result.accounts);
      }
    } catch {
      // Preserve the accepted projection during reconnects so cards do not flash between sections.
    }
  };
  const resetAuthorization = () => {
    authorizationGeneration += 1;
    setConsent(null);
    const flowId = pendingFlowId;
    pendingFlowId = null;
    authorizationWindow?.close();
    authorizationWindow = null;
    setBusy(false);
    setError(null);
    return flowId;
  };
  const cancelAuthorization = () => {
    const client = context.gateway.snapshot.client;
    const flowId = resetAuthorization();
    if (flowId && client) {
      void client
        .request("googleWorkspace.gmail.authorize.cancel", { flowId })
        .catch(() => undefined);
    }
  };
  const authorize = async (
    permissions: Array<"read" | "send" | "manage" | "import">,
    accountId?: string,
  ) => {
    const client = context.gateway.snapshot.client;
    if (!client) {
      return;
    }
    const generation = ++authorizationGeneration;
    setSupplement(Boolean(accountId));
    setConsent("waiting");
    const authorizationTab = hasNativeExternalLink()
      ? null
      : reserveExternalWindowForDeferredNavigation();
    authorizationWindow = authorizationTab;
    setBusy(true);
    setError(null);
    try {
      const started = await client.request<{
        flowId: string;
        authorizationUrl: string;
        expiresAt: number;
      }>("googleWorkspace.gmail.authorize.begin", {
        permissions,
        ...(accountId ? { accountId } : {}),
      });
      if (!active || generation !== authorizationGeneration) {
        authorizationTab?.close();
        void client
          .request("googleWorkspace.gmail.authorize.cancel", { flowId: started.flowId })
          .catch(() => undefined);
        return;
      }
      pendingFlowId = started.flowId;
      if (!postNativeExternalLink(started.authorizationUrl)) {
        if (authorizationTab) {
          authorizationTab.location.href = started.authorizationUrl;
        } else {
          openExternalUrlSafe(started.authorizationUrl);
        }
      }
      while (Date.now() < started.expiresAt) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 1_000);
        });
        if (!active || generation !== authorizationGeneration) {
          return;
        }
        const flow = await client.request<GmailOAuthFlow>(
          "googleWorkspace.gmail.authorize.status",
          { flowId: started.flowId },
        );
        if (!active || generation !== authorizationGeneration) {
          return;
        }
        if (flow.state === "pending") {
          continue;
        }
        if (flow.state !== "connected") {
          throw new Error(googleAuthorizationFailure(flow.error ?? notConnected()));
        }
        pendingFlowId = null;
        setConsent(
          flow.account && permissions.some((permission) => !flow.account?.permissions[permission])
            ? "missing"
            : null,
        );
        await refresh();
        return;
      }
      if (active && generation === authorizationGeneration) {
        setConsent("expired");
      }
    } catch (cause) {
      authorizationTab?.close();
      if (active && generation === authorizationGeneration) {
        setConsent(null);
        setError(formatUiError(cause));
      }
    } finally {
      if (generation === authorizationGeneration) {
        pendingFlowId = null;
        authorizationWindow = null;
        if (active) {
          setBusy(false);
        }
      }
    }
  };
  const disconnectAccount = async (accountId: string) => {
    const client = context.gateway.snapshot.client;
    if (!client) {
      throw new Error(notConnected());
    }
    await client.request("googleWorkspace.gmail.accounts.disconnect", { accountId });
    await refresh();
  };
  const disconnectAll = async () => {
    const client = context.gateway.snapshot.client;
    if (!client) {
      throw new Error(notConnected());
    }
    await client.request("googleWorkspace.gmail.accounts.disconnectAll", {});
    await refresh();
  };
  const updateActionPolicy = async (
    account: GmailAccount,
    action: GmailAction,
    decision: GmailActionDecision,
  ) => {
    const client = context.gateway.snapshot.client;
    if (!client) {
      throw new Error(notConnected());
    }
    setBusy(true);
    setError(null);
    try {
      await client.request("googleWorkspace.gmail.policy.update", {
        accountId: account.accountId,
        action,
        decision,
      });
      await refresh();
    } catch (cause) {
      if (active) {
        setError(formatUiError(cause));
      }
    } finally {
      if (active) {
        setBusy(false);
      }
    }
  };
  const dispose = () => {
    const flowId = pendingFlowId;
    const client = context.gateway.snapshot.client;
    active = false;
    authorizationGeneration += 1;
    pendingFlowId = null;
    authorizationWindow?.close();
    authorizationWindow = null;
    readId += 1;
    if (flowId && client) {
      void client
        .request("googleWorkspace.gmail.authorize.cancel", { flowId })
        .catch(() => undefined);
    }
  };

  return {
    accounts,
    selectedAccountId,
    setSelectedAccountId,
    available,
    busy,
    supplement,
    consent,
    error,
    cancelAuthorization,
    clearAccounts() {
      // Never send an old flow ID through the new account's client.
      resetAuthorization();
      setSelectedAccountId(null);
      readId++;
      setAccounts([]);
    },
    refresh,
    authorize,
    updateActionPolicy,
    disconnectAccount,
    disconnectAll,
    dispose,
  };
}

export type GmailConnectionsController = ReturnType<typeof createGmailConnectionsController>;

function GmailActionRow(props: {
  account: GmailAccount;
  action: GmailAction;
  permission: GmailPermission;
  label: string;
  controller: GmailConnectionsController;
  copy: GmailConnectionsCopy;
}) {
  const googleAuthorized = () => props.account.permissions[props.permission];
  return (
    <div class="apps-connections__gmail-permission" data-gmail-permission={props.action}>
      <span>{props.label}</span>
      <label class="apps-connections__gmail-policy">
        <span class="sr-only">
          {props.label}: {props.copy.gmailExecutionPolicy}
        </span>
        <select
          value={props.account.actionPolicies[props.action]}
          disabled={props.controller.busy()}
          onChange={(event) => {
            void props.controller.updateActionPolicy(
              props.account,
              props.action,
              event.currentTarget.value as GmailActionDecision,
            );
          }}
        >
          <option value="allow">{props.copy.gmailPolicyAllow}</option>
          <option value="ask">{props.copy.gmailPolicyAsk}</option>
          <option value="deny">{props.copy.gmailPolicyDeny}</option>
        </select>
      </label>
      <span class="apps-connections__gmail-google-access">
        <span class="apps-connections__gmail-permission-status">
          <span class="sr-only">{props.copy.gmailGoogleAccess}: </span>
          {googleAuthorized()
            ? props.account.refreshFailed
              ? "—"
              : props.copy.gmailAuthorized
            : props.copy.gmailNeedsAdditionalAccess}
        </span>
        <Show when={!googleAuthorized()}>
          <button
            type="button"
            class="btn btn--sm"
            disabled={props.controller.busy()}
            onClick={() =>
              void props.controller.authorize([props.permission], props.account.accountId)
            }
          >
            {props.copy.gmailAddAccess}
          </button>
        </Show>
      </span>
    </div>
  );
}

export function GmailConnectedCards(props: {
  controller: GmailConnectionsController;
  copy: GmailConnectionsCopy & { connected: string; manage: string };
  meta: string;
  disconnecting: boolean;
  confirmDisconnect: (key: string, title: string, disconnect: () => Promise<void>) => Promise<void>;
  open: (dialog: "gmail") => void;
}) {
  return (
    <For each={props.controller.accounts()}>
      {(account) => (
        <ConnectedCard
          title={props.copy.gmail}
          description={account.email}
          icon={<Icon name="mail" />}
          status={account.refreshFailed ? props.copy.googleRefreshFailed : props.copy.connected}
          needsAttention={account.refreshFailed}
          meta={props.meta}
          disconnectAction={props.copy.disconnect}
          manageAction={props.copy.manage}
          disconnectDisabled={props.disconnecting || props.controller.busy()}
          onDisconnect={() => {
            const controller = props.controller;
            void props.confirmDisconnect(account.accountId, account.email, () =>
              controller.disconnectAccount(account.accountId),
            );
          }}
          onManage={() => {
            props.controller.setSelectedAccountId(account.accountId);
            props.open("gmail");
          }}
        />
      )}
    </For>
  );
}

export function GmailConnectionsDialog(props: {
  controller: GmailConnectionsController;
  copy: GmailConnectionsCopy;
  disconnecting: boolean;
  confirmDisconnect: (key: string, title: string, disconnect: () => Promise<void>) => Promise<void>;
}) {
  const selectedAccount = createMemo(() => {
    const accounts = props.controller.accounts();
    return (
      accounts.find((account) => account.accountId === props.controller.selectedAccountId()) ??
      accounts[0]
    );
  });

  return (
    <div class="apps-connections__gmail">
      <p class="apps-connections__gmail-description">{props.copy.gmailDescription}</p>
      <Show
        when={
          !selectedAccount() ||
          props.controller.consent() ||
          Object.values(selectedAccount()?.permissions ?? {}).includes(false)
        }
      >
        <GoogleConsent
          copy={props.copy}
          state={props.controller.consent()}
          additional={
            props.controller.consent() ? props.controller.supplement() : Boolean(selectedAccount())
          }
          busy={props.controller.busy()}
          cancel={props.controller.cancelAuthorization}
        />
      </Show>
      <Show when={props.controller.error()} keyed>
        {(message) => (
          <InlineAlert tone="danger" role="alert">
            {message}
          </InlineAlert>
        )}
      </Show>
      <div class="apps-connections__gmail-accounts">
        <For each={props.controller.accounts()}>
          {(account) => (
            <div
              class={
                selectedAccount()?.accountId === account.accountId
                  ? "apps-connections__gmail-account apps-connections__gmail-account--selected"
                  : "apps-connections__gmail-account"
              }
            >
              <button
                type="button"
                class="apps-connections__gmail-account-select"
                aria-pressed={selectedAccount()?.accountId === account.accountId ? "true" : "false"}
                onClick={() => props.controller.setSelectedAccountId(account.accountId)}
              >
                <span class="apps-connections__gmail-avatar" aria-hidden="true">
                  {account.email.slice(0, 1).toUpperCase()}
                </span>
                <strong>{account.email}</strong>
              </button>
              <button
                type="button"
                class="btn btn--sm btn--danger apps-connections__gmail-disconnect"
                disabled={props.controller.busy() || props.disconnecting}
                onClick={() => {
                  const controller = props.controller;
                  void props.confirmDisconnect(account.accountId, account.email, () =>
                    controller.disconnectAccount(account.accountId),
                  );
                }}
              >
                {props.copy.disconnect.replace(/…$/u, "")}
              </button>
            </div>
          )}
        </For>
        <button
          type="button"
          class="apps-connections__gmail-add-account"
          disabled={props.controller.busy()}
          onClick={() => void props.controller.authorize(["read", "send"])}
        >
          {props.copy.gmailAddAccount}
        </button>
      </div>
      <Show when={selectedAccount()} keyed>
        {(account) => (
          <div class="apps-connections__gmail-permissions">
            <Show when={account.refreshFailed}>
              <InlineAlert tone="danger" role="alert">
                {props.copy.googleRefreshFailed}
                <button
                  type="button"
                  class="btn btn--sm"
                  disabled={props.controller.busy()}
                  onClick={() => void props.controller.authorize(["read"], account.accountId)}
                >
                  {props.copy.gmailAddAccess}
                </button>
              </InlineAlert>
            </Show>
            <p class="apps-connections__gmail-permissions-description">
              {props.copy.gmailPermissionsDescription}
            </p>
            <div class="apps-connections__gmail-permission-headings" aria-hidden="true">
              <span />
              <span>{props.copy.gmailExecutionPolicy}</span>
              <span>{props.copy.gmailGoogleAccess}</span>
            </div>
            <section class="apps-connections__gmail-permission-section">
              <h3>{props.copy.gmailReadPermissions}</h3>
              <GmailActionRow
                account={account}
                action="accessDrafts"
                permission="read"
                label={props.copy.gmailAccessDraftsAction}
                controller={props.controller}
                copy={props.copy}
              />
              <GmailActionRow
                account={account}
                action="accessLabels"
                permission="read"
                label={props.copy.gmailAccessLabelsAction}
                controller={props.controller}
                copy={props.copy}
              />
              <GmailActionRow
                account={account}
                action="search"
                permission="read"
                label={props.copy.gmailSearchAction}
                controller={props.controller}
                copy={props.copy}
              />
              <GmailActionRow
                account={account}
                action="read"
                permission="read"
                label={props.copy.gmailReadAction}
                controller={props.controller}
                copy={props.copy}
              />
            </section>
            <section class="apps-connections__gmail-permission-section">
              <h3>{props.copy.gmailWritePermissions}</h3>
              <GmailActionRow
                account={account}
                action="draft"
                permission="send"
                label={props.copy.gmailDraftAction}
                controller={props.controller}
                copy={props.copy}
              />
              <GmailActionRow
                account={account}
                action="manageLabels"
                permission="manage"
                label={props.copy.gmailManageLabelsAction}
                controller={props.controller}
                copy={props.copy}
              />
              <GmailActionRow
                account={account}
                action="markRead"
                permission="manage"
                label={props.copy.gmailMarkReadAction}
                controller={props.controller}
                copy={props.copy}
              />
              <GmailActionRow
                account={account}
                action="import"
                permission="import"
                label={props.copy.gmailImportAction}
                controller={props.controller}
                copy={props.copy}
              />
              <GmailActionRow
                account={account}
                action="send"
                permission="send"
                label={props.copy.gmailSendAction}
                controller={props.controller}
                copy={props.copy}
              />
              <GmailActionRow
                account={account}
                action="trash"
                permission="manage"
                label={props.copy.gmailTrashAction}
                controller={props.controller}
                copy={props.copy}
              />
            </section>
          </div>
        )}
      </Show>
      <div class="apps-connections__gmail-footer">
        <Show when={props.controller.accounts().length > 0}>
          <button
            type="button"
            class="btn btn--danger"
            disabled={props.controller.busy() || props.disconnecting}
            onClick={() => {
              const controller = props.controller;
              void props.confirmDisconnect("gmail-all", props.copy.gmail, () =>
                controller.disconnectAll(),
              );
            }}
          >
            {props.copy.disconnectAll}
          </button>
        </Show>
      </div>
    </div>
  );
}
