import { createSignal, For, Show } from "solid-js";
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
import {
  GoogleConsent,
  googleAuthorizationFailure,
  type GoogleConsentState,
  type GoogleConsentCopy,
} from "./control-ui-google-consent.tsx";

export type GoogleWorkspaceService = "drive" | "sheets" | "docs";
type ActionDecision = "allow" | "ask" | "deny";

function actionDecision(value: string): ActionDecision {
  return value === "allow" || value === "deny" ? value : "ask";
}

export type GoogleWorkspaceConnection = {
  service: GoogleWorkspaceService;
  email: string;
  connectedAt: number;
  updatedAt: number;
  googleAuthorized: boolean;
  refreshFailed?: boolean;
  actionPolicies: Record<string, ActionDecision>;
};

type OAuthFlow = {
  flowId: string;
  state: "pending" | "connected" | "failed" | "cancelled";
  connection?: GoogleWorkspaceConnection;
  error?: string;
};

export type GoogleWorkspaceConnectionsCopy = {
  googleDrive: string;
  googleDriveDescription: string;
  googleSheets: string;
  googleSheetsDescription: string;
  googleDocs: string;
  googleDocsDescription: string;
  googleSingleAccount: string;
  googleRefreshFailed: string;
  googlePermissionsDescription: string;
  googleReadPermissions: string;
  googleWritePermissions: string;
  googleAccessFiles: string;
  googleViewSharing: string;
  googleCreatePrivateFiles: string;
  googleCreateSharedFiles: string;
  googleUpdatePrivateFiles: string;
  googleUpdateSharedFiles: string;
  googleTrashFiles: string;
  googleManageSharing: string;
  googleDeleteFiles: string;
  googleAccessSpreadsheets: string;
  googleCreateSpreadsheets: string;
  googleUpdatePrivateSpreadsheetValues: string;
  googleUpdateSharedSpreadsheetValues: string;
  googleEditPrivateSpreadsheets: string;
  googleEditSharedSpreadsheets: string;
  googleClearSpreadsheetValues: string;
  googleAccessDocuments: string;
  googleCreateDocuments: string;
  googleEditPrivateDocuments: string;
  googleEditSharedDocuments: string;
};

export const emptyGoogleWorkspaceConnectionsCopy: GoogleWorkspaceConnectionsCopy = {
  googleDrive: "",
  googleDriveDescription: "",
  googleSheets: "",
  googleSheetsDescription: "",
  googleDocs: "",
  googleDocsDescription: "",
  googleSingleAccount: "",
  googleRefreshFailed: "",
  googlePermissionsDescription: "",
  googleReadPermissions: "",
  googleWritePermissions: "",
  googleAccessFiles: "",
  googleViewSharing: "",
  googleCreatePrivateFiles: "",
  googleCreateSharedFiles: "",
  googleUpdatePrivateFiles: "",
  googleUpdateSharedFiles: "",
  googleTrashFiles: "",
  googleManageSharing: "",
  googleDeleteFiles: "",
  googleAccessSpreadsheets: "",
  googleCreateSpreadsheets: "",
  googleUpdatePrivateSpreadsheetValues: "",
  googleUpdateSharedSpreadsheetValues: "",
  googleEditPrivateSpreadsheets: "",
  googleEditSharedSpreadsheets: "",
  googleClearSpreadsheetValues: "",
  googleAccessDocuments: "",
  googleCreateDocuments: "",
  googleEditPrivateDocuments: "",
  googleEditSharedDocuments: "",
};

const SERVICE_ACTIONS: Record<GoogleWorkspaceService, { read: string[]; write: string[] }> = {
  drive: {
    read: ["accessFiles", "viewSharing"],
    write: [
      "createPrivateFiles",
      "createSharedFiles",
      "updatePrivateFiles",
      "updateSharedFiles",
      "trashFiles",
      "manageSharing",
      "deleteFiles",
    ],
  },
  sheets: {
    read: ["accessSpreadsheets"],
    write: [
      "createSpreadsheets",
      "updatePrivateSpreadsheetValues",
      "updateSharedSpreadsheetValues",
      "editPrivateSpreadsheets",
      "editSharedSpreadsheets",
      "clearSpreadsheetValues",
    ],
  },
  docs: {
    read: ["accessDocuments"],
    write: ["createDocuments", "editPrivateDocuments", "editSharedDocuments"],
  },
};

const SERVICES = ["drive", "sheets", "docs"] as const;

function serviceTitle(copy: GoogleWorkspaceConnectionsCopy, service: GoogleWorkspaceService) {
  return service === "drive"
    ? copy.googleDrive
    : service === "sheets"
      ? copy.googleSheets
      : copy.googleDocs;
}

function serviceDescription(copy: GoogleWorkspaceConnectionsCopy, service: GoogleWorkspaceService) {
  return service === "drive"
    ? copy.googleDriveDescription
    : service === "sheets"
      ? copy.googleSheetsDescription
      : copy.googleDocsDescription;
}

function serviceIcon(service: GoogleWorkspaceService) {
  return service === "drive" ? "folder" : service === "sheets" ? "file" : "fileText";
}

export function createGoogleWorkspaceConnectionsController(notConnected: () => string) {
  const context = useApplication();
  const [connections, setConnections] = createSignal<
    Partial<Record<GoogleWorkspaceService, GoogleWorkspaceConnection>>
  >({});
  const [consent, setConsent] = createSignal<GoogleConsentState>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let active = true;
  let readId = 0;
  let authorizationGeneration = 0;
  let authorizationWindow: Window | null = null;
  let pendingFlowId: string | null = null;

  const available = () =>
    canCallGatewayMethod(context.gateway.snapshot, "googleWorkspace.services.get", "operator.read");
  const refresh = async () => {
    const currentReadId = ++readId;
    const snapshot = context.gateway.snapshot;
    const client = snapshot.client;
    if (!client || !available()) {
      if (active && currentReadId === readId) {
        setConnections({});
      }
      return;
    }
    try {
      const result = await client.request<{
        connections: Partial<Record<GoogleWorkspaceService, GoogleWorkspaceConnection>>;
      }>("googleWorkspace.services.get", {});
      if (active && currentReadId === readId) {
        setConnections(result.connections);
      }
    } catch {
      // Preserve the accepted projection during reconnects.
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
        .request("googleWorkspace.services.authorize.cancel", { flowId })
        .catch(() => undefined);
    }
  };
  const authorize = async (service: GoogleWorkspaceService) => {
    const client = context.gateway.snapshot.client;
    if (!client) {
      return;
    }
    const generation = ++authorizationGeneration;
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
      }>("googleWorkspace.services.authorize.begin", { service });
      if (!active || generation !== authorizationGeneration) {
        authorizationTab?.close();
        void client
          .request("googleWorkspace.services.authorize.cancel", { flowId: started.flowId })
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
        const flow = await client.request<OAuthFlow>("googleWorkspace.services.authorize.status", {
          flowId: started.flowId,
        });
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
        setConsent(flow.connection?.googleAuthorized === false ? "missing" : null);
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
  const disconnect = async (service: GoogleWorkspaceService) => {
    const client = context.gateway.snapshot.client;
    if (!client) {
      throw new Error(notConnected());
    }
    await client.request("googleWorkspace.services.disconnect", { service });
    await refresh();
  };
  const updateActionPolicy = async (
    service: GoogleWorkspaceService,
    action: string,
    decision: ActionDecision,
  ) => {
    const client = context.gateway.snapshot.client;
    if (!client) {
      throw new Error(notConnected());
    }
    setBusy(true);
    setError(null);
    try {
      await client.request("googleWorkspace.services.policy.update", {
        service,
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
        .request("googleWorkspace.services.authorize.cancel", { flowId })
        .catch(() => undefined);
    }
  };
  return {
    connections,
    available,
    busy,
    consent,
    error,
    clearAccounts() {
      // Never send an old flow ID through the new account's client.
      resetAuthorization();
      readId++;
      setConnections({});
    },
    refresh,
    authorize,
    cancelAuthorization,
    disconnect,
    updateActionPolicy,
    connectedCount: () => Object.values(connections()).filter(Boolean).length,
    dispose,
  };
}

type GoogleWorkspaceSectionCopy = GoogleWorkspaceConnectionsCopy & {
  connected: string;
  connect: string;
  disconnect: string;
  manage: string;
};

export function GoogleWorkspaceConnectedCards(props: {
  controller: GoogleWorkspaceConnectionsController;
  copy: GoogleWorkspaceSectionCopy;
  meta: string;
  disconnecting: boolean;
  confirmDisconnect: (key: string, title: string, disconnect: () => Promise<void>) => Promise<void>;
  open: (service: GoogleWorkspaceService) => void;
}) {
  return (
    <For each={SERVICES}>
      {(service) => (
        <Show when={props.controller.connections()[service]} keyed>
          {(connection) => {
            const controller = props.controller;
            const email = connection.email;
            return (
              <ConnectedCard
                title={serviceTitle(props.copy, service)}
                description={email}
                icon={<Icon name={serviceIcon(service)} />}
                status={
                  connection.refreshFailed ? props.copy.googleRefreshFailed : props.copy.connected
                }
                needsAttention={connection.refreshFailed}
                meta={props.meta}
                disconnectAction={props.copy.disconnect}
                manageAction={props.copy.manage}
                disconnectDisabled={props.disconnecting || controller.busy()}
                onDisconnect={() =>
                  void props.confirmDisconnect(service, email, () => controller.disconnect(service))
                }
                onManage={() => props.open(service)}
              />
            );
          }}
        </Show>
      )}
    </For>
  );
}

export function GoogleWorkspaceCatalogRows(props: {
  controller: GoogleWorkspaceConnectionsController;
  copy: GoogleWorkspaceSectionCopy & { googleSingleAccount: string };
  open: (service: GoogleWorkspaceService) => void;
}) {
  return (
    <Show when={props.controller.available()}>
      <For each={SERVICES}>
        {(service) => (
          <Show when={!props.controller.connections()[service]}>
            <ConnectionRow
              title={serviceTitle(props.copy, service)}
              description={serviceDescription(props.copy, service)}
              icon={<Icon name={serviceIcon(service)} />}
              status={props.copy.googleSingleAccount}
              action={props.copy.connect}
              onAction={() => props.open(service)}
            />
          </Show>
        )}
      </For>
    </Show>
  );
}

export type GoogleWorkspaceConnectionsController = ReturnType<
  typeof createGoogleWorkspaceConnectionsController
>;

function actionLabel(copy: GoogleWorkspaceConnectionsCopy, action: string): string {
  const labels: Record<string, string> = {
    accessFiles: copy.googleAccessFiles,
    viewSharing: copy.googleViewSharing,
    createPrivateFiles: copy.googleCreatePrivateFiles,
    createSharedFiles: copy.googleCreateSharedFiles,
    updatePrivateFiles: copy.googleUpdatePrivateFiles,
    updateSharedFiles: copy.googleUpdateSharedFiles,
    trashFiles: copy.googleTrashFiles,
    manageSharing: copy.googleManageSharing,
    deleteFiles: copy.googleDeleteFiles,
    accessSpreadsheets: copy.googleAccessSpreadsheets,
    createSpreadsheets: copy.googleCreateSpreadsheets,
    updatePrivateSpreadsheetValues: copy.googleUpdatePrivateSpreadsheetValues,
    updateSharedSpreadsheetValues: copy.googleUpdateSharedSpreadsheetValues,
    editPrivateSpreadsheets: copy.googleEditPrivateSpreadsheets,
    editSharedSpreadsheets: copy.googleEditSharedSpreadsheets,
    clearSpreadsheetValues: copy.googleClearSpreadsheetValues,
    accessDocuments: copy.googleAccessDocuments,
    createDocuments: copy.googleCreateDocuments,
    editPrivateDocuments: copy.googleEditPrivateDocuments,
    editSharedDocuments: copy.googleEditSharedDocuments,
  };
  return labels[action] ?? action;
}

function WorkspaceActionRow(props: {
  service: GoogleWorkspaceService;
  action: string;
  connection: GoogleWorkspaceConnection;
  controller: GoogleWorkspaceConnectionsController;
  copy: GoogleWorkspaceConnectionsCopy & {
    gmailPolicyAllow: string;
    gmailPolicyAsk: string;
    gmailPolicyDeny: string;
    gmailExecutionPolicy: string;
    gmailGoogleAccess: string;
    gmailAuthorized: string;
    gmailNeedsAdditionalAccess: string;
    gmailAddAccess: string;
  };
}) {
  const label = () => actionLabel(props.copy, props.action);
  return (
    <div class="apps-connections__gmail-permission" data-google-action={props.action}>
      <span>{label()}</span>
      <label class="apps-connections__gmail-policy">
        <span class="sr-only">
          {label()}: {props.copy.gmailExecutionPolicy}
        </span>
        <select
          value={props.connection.actionPolicies[props.action] ?? "ask"}
          disabled={props.controller.busy()}
          onChange={(event) =>
            void props.controller.updateActionPolicy(
              props.service,
              props.action,
              actionDecision(event.currentTarget.value),
            )
          }
        >
          <option value="allow">{props.copy.gmailPolicyAllow}</option>
          <option value="ask">{props.copy.gmailPolicyAsk}</option>
          <option value="deny">{props.copy.gmailPolicyDeny}</option>
        </select>
      </label>
      <span class="apps-connections__gmail-google-access">
        <span class="apps-connections__gmail-permission-status">
          {props.connection.googleAuthorized
            ? props.copy.gmailAuthorized
            : props.copy.gmailNeedsAdditionalAccess}
        </span>
      </span>
    </div>
  );
}

export function GoogleWorkspaceConnectionDialog(props: {
  service: GoogleWorkspaceService;
  controller: GoogleWorkspaceConnectionsController;
  copy: GoogleWorkspaceConnectionsCopy &
    GoogleConsentCopy & {
      gmailPolicyAllow: string;
      gmailPolicyAsk: string;
      gmailPolicyDeny: string;
      gmailExecutionPolicy: string;
      gmailGoogleAccess: string;
      gmailAuthorized: string;
      gmailNeedsAdditionalAccess: string;
      gmailAddAccess: string;
      connect: string;
      disconnect: string;
    };
  disconnecting: boolean;
  confirmDisconnect: (key: string, title: string, disconnect: () => Promise<void>) => Promise<void>;
}) {
  const connection = () => props.controller.connections()[props.service];
  return (
    <div class="apps-connections__gmail">
      <p class="apps-connections__gmail-description">{props.copy.googlePermissionsDescription}</p>
      <Show when={connection()?.refreshFailed}>
        <InlineAlert tone="danger">{props.copy.googleRefreshFailed}</InlineAlert>
      </Show>
      <Show when={!connection()?.googleAuthorized || props.controller.consent()}>
        <GoogleConsent
          copy={props.copy}
          state={props.controller.consent()}
          additional={Boolean(connection())}
          busy={props.controller.busy()}
          cancel={props.controller.cancelAuthorization}
          grant={
            connection() && !connection()?.googleAuthorized
              ? () => void props.controller.authorize(props.service)
              : undefined
          }
          label={props.copy.gmailAddAccess}
        />
      </Show>
      <Show when={props.controller.error()} keyed>
        {(message) => (
          <InlineAlert tone="danger" role="alert">
            {message}
          </InlineAlert>
        )}
      </Show>
      <Show
        when={connection()}
        keyed
        fallback={
          <button
            type="button"
            class="apps-connections__gmail-add-account"
            disabled={props.controller.busy()}
            onClick={() => void props.controller.authorize(props.service)}
          >
            {props.copy.connect}
          </button>
        }
      >
        {(account) => {
          const controller = props.controller;
          const email = account.email;
          const service = props.service;
          return (
            <>
              <div class="apps-connections__gmail-account apps-connections__gmail-account--selected">
                <div class="apps-connections__gmail-account-select">
                  <span class="apps-connections__gmail-avatar" aria-hidden="true">
                    {email.slice(0, 1).toUpperCase()}
                  </span>
                  <strong>{email}</strong>
                </div>
                <button
                  type="button"
                  class="btn btn--sm btn--danger apps-connections__gmail-disconnect"
                  disabled={props.controller.busy() || props.disconnecting}
                  onClick={() => {
                    void props.confirmDisconnect(service, email, () =>
                      controller.disconnect(service),
                    );
                  }}
                >
                  {props.copy.disconnect.replace(/…$/u, "")}
                </button>
              </div>
              <div class="apps-connections__gmail-permissions">
                <div class="apps-connections__gmail-permission-headings" aria-hidden="true">
                  <span />
                  <span>{props.copy.gmailExecutionPolicy}</span>
                  <span>{props.copy.gmailGoogleAccess}</span>
                </div>
                <For each={["read", "write"] as const}>
                  {(group) => (
                    <section class="apps-connections__gmail-permission-section">
                      <h3>
                        {group === "read"
                          ? props.copy.googleReadPermissions
                          : props.copy.googleWritePermissions}
                      </h3>
                      <For each={SERVICE_ACTIONS[service][group]}>
                        {(action) => (
                          <WorkspaceActionRow
                            service={service}
                            action={action}
                            connection={account}
                            controller={props.controller}
                            copy={props.copy}
                          />
                        )}
                      </For>
                    </section>
                  )}
                </For>
              </div>
            </>
          );
        }}
      </Show>
    </div>
  );
}
