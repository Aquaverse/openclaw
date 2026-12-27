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
import { ConnectedCard, ConnectionRow } from "./control-ui-apps-connections-presentation.tsx";

type OutlookAction = "accessMessages" | "searchMessages" | "deleteEmails" | "markRead" | "send";
type OutlookDecision = "allow" | "ask" | "deny";
type OutlookPermission = "readWrite" | "send";

export type OutlookMailAccount = {
  accountId: string;
  email: string;
  displayName?: string;
  connectedAt: number;
  updatedAt: number;
  permissions: Record<OutlookPermission, boolean>;
  actionPolicies: Record<OutlookAction, OutlookDecision>;
};

type OutlookOAuthFlow = {
  flowId: string;
  state: "pending" | "connected" | "failed" | "cancelled";
  account?: OutlookMailAccount;
  error?: string;
};

export type OutlookMailConnectionsCopy = {
  outlookMail: string;
  outlookMailDescription: string;
  outlookMailAddAccount: string;
  outlookMailPermissionsDescription: string;
  outlookMailReadPermissions: string;
  outlookMailWritePermissions: string;
  outlookMailAccessMessagesAction: string;
  outlookMailSearchMessagesAction: string;
  outlookMailDeleteEmailsAction: string;
  outlookMailMarkReadAction: string;
  outlookMailSendAction: string;
  outlookMailPolicyAllow: string;
  outlookMailPolicyAsk: string;
  outlookMailPolicyDeny: string;
  outlookMailExecutionPolicy: string;
  outlookMailMicrosoftAccess: string;
  outlookMailAuthorized: string;
  outlookMailNeedsAdditionalAccess: string;
  outlookMailAddAccess: string;
};

export const emptyOutlookMailConnectionsCopy: OutlookMailConnectionsCopy = {
  outlookMail: "",
  outlookMailDescription: "",
  outlookMailAddAccount: "",
  outlookMailPermissionsDescription: "",
  outlookMailReadPermissions: "",
  outlookMailWritePermissions: "",
  outlookMailAccessMessagesAction: "",
  outlookMailSearchMessagesAction: "",
  outlookMailDeleteEmailsAction: "",
  outlookMailMarkReadAction: "",
  outlookMailSendAction: "",
  outlookMailPolicyAllow: "",
  outlookMailPolicyAsk: "",
  outlookMailPolicyDeny: "",
  outlookMailExecutionPolicy: "",
  outlookMailMicrosoftAccess: "",
  outlookMailAuthorized: "",
  outlookMailNeedsAdditionalAccess: "",
  outlookMailAddAccess: "",
};

export function createOutlookMailConnectionsController(notConnected: () => string) {
  const context = useApplication();
  const [accounts, setAccounts] = createSignal<OutlookMailAccount[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let active = true;
  let readId = 0;
  let authorizationGeneration = 0;
  let authorizationWindow: Window | null = null;
  let pendingFlowId: string | null = null;

  const available = () =>
    canCallGatewayMethod(context.gateway.snapshot, "outlookMail.accounts.list", "operator.read");
  const refresh = async () => {
    const currentReadId = ++readId;
    const client = context.gateway.snapshot.client;
    if (!client || !available()) {
      if (active && currentReadId === readId) {
        setAccounts([]);
      }
      return;
    }
    try {
      const result = await client.request<{ accounts: OutlookMailAccount[] }>(
        "outlookMail.accounts.list",
        {},
      );
      if (active && currentReadId === readId) {
        setAccounts(result.accounts);
      }
    } catch {
      // Preserve the accepted account projection during transient reconnects.
    }
  };
  const resetAuthorization = () => {
    authorizationGeneration += 1;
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
      void client.request("outlookMail.authorize.cancel", { flowId }).catch(() => undefined);
    }
  };
  const authorize = async (accountId?: string) => {
    const client = context.gateway.snapshot.client;
    if (!client) {
      return;
    }
    const generation = ++authorizationGeneration;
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
      }>("outlookMail.authorize.begin", accountId ? { accountId } : {});
      if (!active || generation !== authorizationGeneration) {
        authorizationTab?.close();
        void client
          .request("outlookMail.authorize.cancel", { flowId: started.flowId })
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
        const flow = await client.request<OutlookOAuthFlow>("outlookMail.authorize.status", {
          flowId: started.flowId,
        });
        if (flow.state === "pending") {
          continue;
        }
        if (flow.state !== "connected") {
          throw new Error(flow.error ?? notConnected());
        }
        pendingFlowId = null;
        await refresh();
        return;
      }
      if (active) {
        throw new Error(notConnected());
      }
    } catch (cause) {
      authorizationTab?.close();
      if (active && generation === authorizationGeneration) {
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
  const updateActionPolicy = async (
    account: OutlookMailAccount,
    action: OutlookAction,
    decision: OutlookDecision,
  ) => {
    const client = context.gateway.snapshot.client;
    if (!client) {
      throw new Error(notConnected());
    }
    setBusy(true);
    setError(null);
    try {
      await client.request("outlookMail.policy.update", {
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
  const disconnectAccount = async (accountId: string) => {
    const client = context.gateway.snapshot.client;
    if (!client) {
      throw new Error(notConnected());
    }
    await client.request("outlookMail.accounts.disconnect", { accountId });
    await refresh();
  };
  const disconnectAll = async () => {
    const client = context.gateway.snapshot.client;
    if (!client) {
      throw new Error(notConnected());
    }
    await client.request("outlookMail.accounts.disconnectAll", {});
    await refresh();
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
      void client.request("outlookMail.authorize.cancel", { flowId }).catch(() => undefined);
    }
  };

  return {
    accounts,
    available,
    busy,
    error,
    cancelAuthorization,
    clearAccounts() {
      // Never send an old flow ID through the new account's client.
      resetAuthorization();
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

export type OutlookMailConnectionsController = ReturnType<
  typeof createOutlookMailConnectionsController
>;

function OutlookActionRow(props: {
  account: OutlookMailAccount;
  action: OutlookAction;
  permission: OutlookPermission;
  label: string;
  controller: OutlookMailConnectionsController;
  copy: OutlookMailConnectionsCopy;
}) {
  const authorized = () => props.account.permissions[props.permission];
  return (
    <div class="apps-connections__gmail-permission" data-outlook-permission={props.action}>
      <span>{props.label}</span>
      <label class="apps-connections__gmail-policy">
        <span class="sr-only">
          {props.label}: {props.copy.outlookMailExecutionPolicy}
        </span>
        <select
          value={props.account.actionPolicies[props.action]}
          disabled={props.controller.busy()}
          onChange={(event) => {
            void props.controller.updateActionPolicy(
              props.account,
              props.action,
              event.currentTarget.value as OutlookDecision,
            );
          }}
        >
          <option value="allow">{props.copy.outlookMailPolicyAllow}</option>
          <option value="ask">{props.copy.outlookMailPolicyAsk}</option>
          <option value="deny">{props.copy.outlookMailPolicyDeny}</option>
        </select>
      </label>
      <span class="apps-connections__gmail-google-access">
        <span class="apps-connections__gmail-permission-status">
          <span class="sr-only">{props.copy.outlookMailMicrosoftAccess}: </span>
          {authorized()
            ? props.copy.outlookMailAuthorized
            : props.copy.outlookMailNeedsAdditionalAccess}
        </span>
        <Show when={!authorized()}>
          <button
            type="button"
            class="btn btn--sm"
            disabled={props.controller.busy()}
            onClick={() => void props.controller.authorize(props.account.accountId)}
          >
            {props.copy.outlookMailAddAccess}
          </button>
        </Show>
      </span>
    </div>
  );
}

export function OutlookMailConnectionsDialog(props: {
  controller: OutlookMailConnectionsController;
  copy: OutlookMailConnectionsCopy & { disconnect: string; disconnectAll: string };
  disconnecting: boolean;
  confirmDisconnect: (key: string, title: string, disconnect: () => Promise<void>) => Promise<void>;
}) {
  const [selectedAccountId, setSelectedAccountId] = createSignal<string | null>(null);
  const selectedAccount = createMemo(() => {
    const accounts = props.controller.accounts();
    return accounts.find((account) => account.accountId === selectedAccountId()) ?? accounts[0];
  });

  return (
    <div class="apps-connections__gmail">
      <p class="apps-connections__gmail-description">{props.copy.outlookMailDescription}</p>
      <Show when={props.controller.error()} keyed>
        {(message) => (
          <InlineAlert tone="danger" role="alert">
            {message}
          </InlineAlert>
        )}
      </Show>
      <div class="apps-connections__gmail-accounts">
        <For each={props.controller.accounts()} keyed={(account) => account.accountId}>
          {(account) => (
            <div
              class={[
                "apps-connections__gmail-account",
                {
                  "apps-connections__gmail-account--selected":
                    selectedAccount()?.accountId === account().accountId,
                },
              ]}
            >
              <button type="button" onClick={() => setSelectedAccountId(account().accountId)}>
                <span class="apps-connections__gmail-avatar">
                  {account().email.slice(0, 1).toUpperCase()}
                </span>
                <span>{account().email}</span>
              </button>
              <button
                type="button"
                class="btn btn--sm"
                disabled={props.controller.busy() || props.disconnecting}
                onClick={() => {
                  const current = account();
                  const controller = props.controller;
                  void props.confirmDisconnect(current.accountId, current.email, () =>
                    controller.disconnectAccount(current.accountId),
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
          onClick={() => void props.controller.authorize()}
        >
          {props.copy.outlookMailAddAccount}
        </button>
      </div>
      <Show when={selectedAccount()} keyed>
        {(account) => (
          <div class="apps-connections__gmail-permissions">
            <p class="apps-connections__gmail-permissions-description">
              {props.copy.outlookMailPermissionsDescription}
            </p>
            <div class="apps-connections__gmail-permission-headings" aria-hidden="true">
              <span />
              <span>{props.copy.outlookMailExecutionPolicy}</span>
              <span>{props.copy.outlookMailMicrosoftAccess}</span>
            </div>
            <section class="apps-connections__gmail-permission-section">
              <h3>{props.copy.outlookMailReadPermissions}</h3>
              <OutlookActionRow
                account={account}
                action="accessMessages"
                permission="readWrite"
                label={props.copy.outlookMailAccessMessagesAction}
                controller={props.controller}
                copy={props.copy}
              />
              <OutlookActionRow
                account={account}
                action="searchMessages"
                permission="readWrite"
                label={props.copy.outlookMailSearchMessagesAction}
                controller={props.controller}
                copy={props.copy}
              />
            </section>
            <section class="apps-connections__gmail-permission-section">
              <h3>{props.copy.outlookMailWritePermissions}</h3>
              <OutlookActionRow
                account={account}
                action="deleteEmails"
                permission="readWrite"
                label={props.copy.outlookMailDeleteEmailsAction}
                controller={props.controller}
                copy={props.copy}
              />
              <OutlookActionRow
                account={account}
                action="markRead"
                permission="readWrite"
                label={props.copy.outlookMailMarkReadAction}
                controller={props.controller}
                copy={props.copy}
              />
              <OutlookActionRow
                account={account}
                action="send"
                permission="send"
                label={props.copy.outlookMailSendAction}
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
              void props.confirmDisconnect("outlook-all", props.copy.outlookMail, () =>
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

type OutlookCatalogCopy = OutlookMailConnectionsCopy & {
  connected: string;
  disconnect: string;
  manage: string;
  multipleAccounts: string;
  add: string;
};

export function OutlookMailConnectedCards(props: {
  controller: OutlookMailConnectionsController;
  copy: OutlookCatalogCopy;
  meta: string;
  disconnecting: boolean;
  confirmDisconnect: (key: string, title: string, disconnect: () => Promise<void>) => Promise<void>;
  open: (dialog: "outlook-mail") => void;
}) {
  return (
    <For each={props.controller.accounts()}>
      {(account) => (
        <ConnectedCard
          title={props.copy.outlookMail}
          description={account.email}
          icon={<Icon name="mail" />}
          status={props.copy.connected}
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
          onManage={() => props.open("outlook-mail")}
        />
      )}
    </For>
  );
}

export function OutlookMailCatalogRow(props: {
  controller: OutlookMailConnectionsController;
  copy: OutlookCatalogCopy;
  open: (dialog: "outlook-mail") => void;
}) {
  return (
    <Show when={props.controller.available()}>
      <ConnectionRow
        title={props.copy.outlookMail}
        description={props.copy.outlookMailDescription}
        icon={<Icon name="mail" />}
        status={props.copy.multipleAccounts}
        action={props.copy.add}
        onAction={() => props.open("outlook-mail")}
      />
    </Show>
  );
}
