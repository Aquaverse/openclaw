import { createSignal, For, Show } from "solid-js";
import { hasNativeExternalLink, postNativeExternalLink } from "../app/native-link-routing.ts";
import { InlineAlert } from "../components/solid/inline-alert.tsx";
import { formatUiError } from "../lib/format-error.ts";
import { canCallGatewayMethod } from "../lib/gateway-methods.ts";
import {
  openExternalUrlSafe,
  reserveExternalWindowForDeferredNavigation,
} from "../lib/open-external-url.ts";
import { useApplication } from "../lib/reactive/context.ts";

export type GmailAccount = {
  accountId: string;
  email: string;
  connectedAt: number;
  updatedAt: number;
  permissions: { read: boolean; send: boolean; manage: boolean };
};

type GmailOAuthFlow = {
  flowId: string;
  state: "pending" | "connected" | "failed" | "cancelled";
  account?: GmailAccount;
  error?: string;
};

export type GmailConnectionsCopy = {
  gmail: string;
  gmailDescription: string;
  gmailAddAccount: string;
  gmailAddSendingAccess: string;
  gmailReadAccess: string;
  gmailSendAccess: string;
  disconnectAll: string;
  disconnect: string;
  needsAttention: string;
  notConnected: string;
};

export function createGmailConnectionsController(notConnected: () => string) {
  const context = useApplication();
  const [accounts, setAccounts] = createSignal<GmailAccount[]>([]);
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
  const cancelAuthorization = () => {
    authorizationGeneration += 1;
    const flowId = pendingFlowId;
    const client = context.gateway.snapshot.client;
    pendingFlowId = null;
    authorizationWindow?.close();
    authorizationWindow = null;
    setBusy(false);
    setError(null);
    if (flowId && client) {
      void client
        .request("googleWorkspace.gmail.authorize.cancel", { flowId })
        .catch(() => undefined);
    }
  };
  const authorize = async (permissions: Array<"read" | "send" | "manage">, accountId?: string) => {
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
    available,
    busy,
    error,
    cancelAuthorization,
    refresh,
    authorize,
    disconnectAccount,
    disconnectAll,
    dispose,
  };
}

export type GmailConnectionsController = ReturnType<typeof createGmailConnectionsController>;

export function GmailConnectionsDialog(props: {
  controller: GmailConnectionsController;
  copy: GmailConnectionsCopy;
  disconnecting: boolean;
  confirmDisconnect: (key: string, title: string, disconnect: () => Promise<void>) => Promise<void>;
}) {
  return (
    <div class="apps-connections__gmail">
      <p class="apps-connections__gmail-description">{props.copy.gmailDescription}</p>
      <Show when={props.controller.error()} keyed>
        {(message) => (
          <InlineAlert tone="danger" role="alert">
            {message}
          </InlineAlert>
        )}
      </Show>
      <For each={props.controller.accounts()}>
        {(account) => (
          <div class="apps-connections__gmail-account">
            <div>
              <strong>{account.email}</strong>
              <p>
                {account.permissions.read ? props.copy.gmailReadAccess : props.copy.needsAttention}
                {account.permissions.send ? ` · ${props.copy.gmailSendAccess}` : ""}
              </p>
            </div>
            <div class="apps-connections__gmail-actions">
              <Show when={!account.permissions.send}>
                <button
                  type="button"
                  class="btn btn--sm"
                  disabled={props.controller.busy()}
                  onClick={() =>
                    void props.controller.authorize(["read", "send"], account.accountId)
                  }
                >
                  {props.copy.gmailAddSendingAccess}
                </button>
              </Show>
              <button
                type="button"
                class="btn btn--sm btn--danger"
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
          </div>
        )}
      </For>
      <div class="apps-connections__gmail-footer">
        <button
          type="button"
          class="btn"
          disabled={props.controller.busy()}
          onClick={() => void props.controller.authorize(["read", "send"])}
        >
          {props.copy.gmailAddAccount}
        </button>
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
