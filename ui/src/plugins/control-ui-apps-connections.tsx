import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { ApplicationGatewaySnapshot } from "../app/context.ts";
import { showConfirmDialog } from "../components/confirm-dialog.ts";
import { ChannelIcon } from "../components/solid/channel-icon.tsx";
import { Icon } from "../components/solid/icon.tsx";
import { InlineAlert } from "../components/solid/inline-alert.tsx";
import { SettingsPage, SettingsPageHeader } from "../components/solid/settings-ui.tsx";
import { createWizardLogin, WizardLogin } from "../components/wizard-login-controller.tsx";
import { channelSnapshotEntryIsActive } from "../lib/channels/index.ts";
import { currentConfigObject } from "../lib/config/config-state-model.ts";
import {
  buildAddMcpServerPatch,
  patchMcpServers,
  summarizeMcpServers,
} from "../lib/config/mcp-servers.ts";
import { formatUiError } from "../lib/format-error.ts";
import { formatCompactMs } from "../lib/format.ts";
import { canCallGatewayMethod } from "../lib/gateway-methods.ts";
import { useApplication } from "../lib/reactive/context.ts";
import { projectRuntimeConfig } from "../lib/reactive/domain-capabilities.ts";
import { createGitHubIdentityView } from "../lib/reactive/domain-github-identity.ts";
import { t } from "../lib/reactive/i18n.ts";
import { defineSolidBridge, type SolidBridgeElement } from "../lib/solid-bridge.ts";
import { ChannelsPage } from "../pages/channels/channels-page.tsx";
import { resolveChannelHealth } from "../pages/channels/view.shared.tsx";
import {
  ChannelConnectionOverlays,
  resolveChannelLabel,
  resolveChannelOrder,
} from "../pages/channels/view.tsx";
import type { ChannelsProps } from "../pages/channels/view.types.ts";
import {
  configuredEmailAccounts,
  removeConfiguredEmailAccount,
} from "../pages/profile/email-accounts.tsx";
import {
  type AppsConnectionsCopy,
  emptyAppsConnectionsCopy,
} from "./control-ui-apps-connections-copy.ts";
import {
  AppsConnectionsDialog,
  InlineGitHubAuthorization,
  PendingGitHubStatus,
} from "./control-ui-apps-connections-dialog.tsx";
import {
  needsGitHubAttention,
  showGitHubDevicePageInline,
  openGitHubDevicePage,
  syncPersonalGitHub,
} from "./control-ui-apps-connections-github.ts";
import { ConnectedCard, ConnectionRow } from "./control-ui-apps-connections-presentation.tsx";
import { createGmailConnectionsController } from "./control-ui-gmail-connections.tsx";
import {
  createGoogleWorkspaceConnectionsController,
  GoogleWorkspaceCatalogRows,
  GoogleWorkspaceConnectedCards,
  type GoogleWorkspaceService,
} from "./control-ui-google-workspace-connections.tsx";
import {
  createOutlookMailConnectionsController,
  OutlookMailCatalogRow,
  OutlookMailConnectedCards,
} from "./control-ui-outlook-mail-connections.tsx";
import "./control-ui-apps-connections.css";

export type { AppsConnectionsCopy } from "./control-ui-apps-connections-copy.ts";

export type AppsConnectionsProps = {
  title: string;
  subtitle: string;
  copy: AppsConnectionsCopy;
  presented: boolean;
};

type ConnectionDialog =
  | "email-add"
  | "email-manage"
  | "github"
  | "gmail"
  | "outlook-mail"
  | GoogleWorkspaceService
  | null;

const presentationRefreshHandlers = new WeakMap<HTMLElement, () => void>();

const FIREFLIES_MCP_SERVER_NAME = "fireflies";
const FIREFLIES_MCP_SERVER_CONFIG = {
  url: "https://api.fireflies.ai/mcp",
  transport: "streamable-http",
  auth: "oauth",
} as const;

type McpAuthStatusResult = {
  serverName: string;
  state: "authorized" | "requires-authorization" | "pending-authorization" | "unauthenticated";
  expiresAt?: number;
};

function AppsConnectionsSurface(
  props: AppsConnectionsProps & {
    channels: ChannelsProps;
    host: SolidBridgeElement<AppsConnectionsProps>;
  },
) {
  const context = useApplication();
  const runtimeConfig = projectRuntimeConfig(context.runtimeConfig);
  const [dialog, setDialog] = createSignal<ConnectionDialog>(null);
  const github = createGitHubIdentityView({
    authorizationStarted: (uri) => {
      if (props.presented && dialog() === "github") {
        openGitHubDevicePage(uri);
      }
    },
    authorizationSucceeded: () => setDialog((open) => (open === "github" ? null : open)),
  });
  const [disconnecting, setDisconnecting] = createSignal<string | null>(null);
  const [disconnectError, setDisconnectError] = createSignal<string | null>(null);
  const [firefliesAuthStatus, setFirefliesAuthStatus] = createSignal<McpAuthStatusResult | null>(
    null,
  );
  const gmail = createGmailConnectionsController(() => props.copy.notConnected);
  const outlookMail = createOutlookMailConnectionsController(() => props.copy.notConnected);
  const googleWorkspace = createGoogleWorkspaceConnectionsController(() => props.copy.notConnected);
  const [githubInitialized, setGithubInitialized] = createSignal(false);
  let githubClientRevision = 0;
  let githubSnapshot: ApplicationGatewaySnapshot | null = null;
  let firefliesStatusReadId = 0;
  let firefliesStatusReadKey: string | null = null;
  let active = true;
  let gatewayHello = context.gateway.snapshot.hello;

  const config = () => currentConfigObject(runtimeConfig.read().state);
  const savedFirefliesServer = () =>
    summarizeMcpServers(currentConfigObject(context.runtimeConfig.state))?.find(
      (server) => server.name.toLowerCase() === "fireflies",
    ) ?? null;
  const firefliesServer = createMemo(
    () =>
      summarizeMcpServers(config())?.find((server) => server.name.toLowerCase() === "fireflies") ??
      null,
  );
  const readFirefliesAuthStatus = async () => {
    const snapshot = context.gateway.snapshot;
    const client = snapshot.client;
    const server = savedFirefliesServer();
    if (!server || !client || !canCallGatewayMethod(snapshot, "mcp.authStatus", "operator.read")) {
      firefliesStatusReadId += 1;
      firefliesStatusReadKey = null;
      setFirefliesAuthStatus(null);
      return;
    }
    const configuredServer = asOptionalRecord(asOptionalRecord(config()?.mcp)?.servers)?.[
      server.name
    ];
    const key = JSON.stringify([snapshot.hello?.server?.connId, server.name, configuredServer]);
    if (key === firefliesStatusReadKey) {
      return;
    }
    firefliesStatusReadKey = key;
    const readId = ++firefliesStatusReadId;
    try {
      const result = await client.request<McpAuthStatusResult>("mcp.authStatus", {
        serverName: server.name,
      });
      if (active && readId === firefliesStatusReadId) {
        setFirefliesAuthStatus(result);
      }
    } catch {
      // Keep the last accepted state while a transient refresh fails. Clearing it here moves the
      // Fireflies card between sections and makes the whole connections page visibly jump.
    }
  };
  const refreshFireflies = async () => {
    firefliesStatusReadKey = null;
    await readFirefliesAuthStatus();
  };
  const firefliesLogin = createWizardLogin({
    getClient: () => context.gateway.snapshot.client,
    getAgentId: () => null,
    onClose: () => {
      firefliesLogin.reset();
      void refreshFireflies();
    },
    requestFailedMessage: () => props.copy.notConnected,
    sessionExpiredMessage: () => props.copy.notConnected,
    onBackgroundCompletion: async () => refreshFireflies(),
  });

  onSettled(() => {
    const apply = (snapshot: ApplicationGatewaySnapshot) => {
      if (
        !githubSnapshot ||
        githubSnapshot.client !== snapshot.client ||
        githubSnapshot.phase !== snapshot.phase ||
        githubSnapshot.selfUser?.id !== snapshot.selfUser?.id ||
        githubSnapshot.hello !== snapshot.hello
      ) {
        githubClientRevision += 1;
      }
      githubSnapshot = snapshot;
      syncPersonalGitHub(github, snapshot, githubClientRevision);
      setGithubInitialized(true);
    };
    const stopGateway = context.gateway.subscribe((snapshot) => {
      const revision = githubClientRevision;
      apply(snapshot);
      if (revision === githubClientRevision) {
        return;
      }
      if (snapshot.hello !== gatewayHello) {
        gatewayHello = snapshot.hello;
        firefliesLogin.reset();
      }
      void readFirefliesAuthStatus();
      void gmail.refresh();
      void outlookMail.refresh();
      void googleWorkspace.refresh();
    });
    const stopConfig = context.runtimeConfig.subscribe(() => void readFirefliesAuthStatus());
    apply(context.gateway.snapshot);
    void context.runtimeConfig.ensureLoaded();
    void readFirefliesAuthStatus();
    void gmail.refresh();
    void outlookMail.refresh();
    void googleWorkspace.refresh();
    presentationRefreshHandlers.set(props.host, () => {
      void github.verify();
      void gmail.refresh();
      void outlookMail.refresh();
      void googleWorkspace.refresh();
    });
    return () => {
      presentationRefreshHandlers.delete(props.host);
      active = false;
      gmail.dispose();
      outlookMail.dispose();
      googleWorkspace.dispose();
      stopGateway();
      stopConfig();
    };
  });

  const dedicatedMailAddresses = createMemo(
    () =>
      new Set(
        [...gmail.accounts(), ...outlookMail.accounts()].map((account) =>
          account.email.trim().toLowerCase(),
        ),
      ),
  );
  const emailAccounts = createMemo(() =>
    Object.entries(configuredEmailAccounts(config())).filter(([, value]) => {
      const account = asOptionalRecord(value);
      const email = typeof account?.email === "string" ? account.email.trim().toLowerCase() : "";
      return !email || !dedicatedMailAddresses().has(email);
    }),
  );
  const channelSnapshot = () => props.channels.channels.channelsSnapshot;
  const channelOrder = createMemo(() => resolveChannelOrder(channelSnapshot()));
  const connectedChannels = createMemo(() =>
    channelOrder().filter((channel) => channelSnapshotEntryIsActive(channelSnapshot(), channel)),
  );
  const slackUsesPersonalIdentity = createMemo(() => {
    const slack = asOptionalRecord(asOptionalRecord(config()?.channels)?.slack);
    if (!slack) {
      return false;
    }
    const configuredForUser = (entry: Record<string, unknown>) =>
      entry.postAs === "user" && entry.userToken !== undefined && entry.userToken !== null;
    if (configuredForUser(slack)) {
      return true;
    }
    const accounts = asOptionalRecord(slack.accounts);
    return Boolean(
      accounts &&
      Object.values(accounts).some((entry) => {
        const account = asOptionalRecord(entry);
        return account ? configuredForUser(account) : false;
      }),
    );
  });
  const inlineGitHub = () => dialog() === "github" && showGitHubDevicePageInline(github);
  const personalGitHub = () => github.read().personal;
  const hasPersonalGitHub = () => Boolean(personalGitHub()?.account);
  const githubUnknown = () =>
    !personalGitHub() || (personalGitHub()?.state === "unavailable" && !hasPersonalGitHub());
  const githubLogin = () => personalGitHub()?.account?.login;
  const githubNeedsAttention = () => needsGitHubAttention(github);
  const firefliesConnected = () => {
    const server = firefliesServer();
    const status = firefliesAuthStatus();
    return server !== null && status?.serverName === server.name && status.state === "authorized";
  };
  const connectedCount = () =>
    emailAccounts().length +
    connectedChannels().length +
    (hasPersonalGitHub() ? 1 : 0) +
    (firefliesConnected() ? 1 : 0) +
    gmail.accounts().length +
    outlookMail.accounts().length +
    googleWorkspace.connectedCount();
  const connectionMeta = () =>
    `${props.copy.lastSynced} ${formatCompactMs(channelSnapshot()?.ts)} · ${props.copy.providedByAskPepio}`;
  const channelIcon = (channel: string) => (
    <ChannelIcon
      channelId={channel}
      label={resolveChannelLabel(props.channels, channel)}
      variant="tile"
      pluginIconUrl={props.channels.presentation.pluginIconUrls[channel]}
    />
  );
  const openChannel = (channel: string) => props.channels.onStartSetup(channel);
  const connectFireflies = async () => {
    let server = firefliesServer();
    if (!server) {
      await patchMcpServers(context.runtimeConfig, {
        buildPatch: (servers) =>
          buildAddMcpServerPatch(servers, FIREFLIES_MCP_SERVER_NAME, FIREFLIES_MCP_SERVER_CONFIG),
        note: "Add Fireflies MCP server",
      });
      server = {
        name: FIREFLIES_MCP_SERVER_NAME,
        enabled: true,
        transport: "streamable-http",
        target: FIREFLIES_MCP_SERVER_CONFIG.url,
        auth: "oauth",
        signIn: "operator",
        toolFilter: false,
        parallel: false,
        tls: null,
      };
    }
    if (
      !server.enabled ||
      server.signIn !== "operator" ||
      !canCallGatewayMethod(context.gateway.snapshot, "mcp.authLogin", "operator.admin")
    ) {
      return;
    }
    firefliesLogin.runner.prepareSignIn("oauth", props.copy.fireflies);
    void firefliesLogin.runner.startMcpLogin(server.name).then((completion) => {
      if (completion) {
        void refreshFireflies();
      }
    });
  };
  const confirmDisconnect = async (key: string, title: string, disconnect: () => Promise<void>) => {
    const label = props.copy.disconnect.replace(/…$/u, "");
    const confirmed = await showConfirmDialog({
      title: `${label} ${title}?`,
      message: t("common.disconnectImpact"),
      confirmLabel: label,
      cancelLabel: t("common.cancel"),
    });
    if (!confirmed) {
      return;
    }
    setDisconnecting(key);
    setDisconnectError(null);
    try {
      await disconnect();
    } catch (cause) {
      setDisconnectError(formatUiError(cause));
    } finally {
      setDisconnecting(null);
    }
  };
  const disconnectFireflies = async () => {
    const server = firefliesServer();
    const client = context.gateway.snapshot.client;
    if (!server || !client) {
      throw new Error(props.copy.notConnected);
    }
    await client.request("mcp.authLogout", { serverName: server.name });
    await refreshFireflies();
  };
  return (
    <div hidden={!props.presented}>
      <SettingsPage wide>
        <div class="apps-connections">
          <SettingsPageHeader title={props.title} subtitle={props.subtitle} stacked />

          <Show
            when={githubInitialized() && !inlineGitHub()}
            fallback={
              <InlineGitHubAuthorization
                active={inlineGitHub()}
                title={props.copy.github}
                github={github}
                close={() => setDialog(null)}
              />
            }
          >
            <section class="apps-connections__section" aria-labelledby="apps-connections-mine">
              <div class="apps-connections__section-heading">
                <h2 id="apps-connections-mine">{props.copy.myConnections}</h2>
                <Show when={!githubUnknown()}>
                  <span class="apps-connections__count" aria-label={String(connectedCount())}>
                    {connectedCount()}
                  </span>
                </Show>
              </div>
              <Show when={githubUnknown()}>
                <PendingGitHubStatus github={github} copy={props.copy} />
              </Show>
              <Show when={disconnectError()} keyed>
                {(message) => (
                  <InlineAlert tone="danger" role="alert">
                    {message}
                  </InlineAlert>
                )}
              </Show>
              <Show when={connectedCount() > 0}>
                <div class="apps-connections__cards">
                  <For each={gmail.accounts()}>
                    {(account) => (
                      <ConnectedCard
                        title={props.copy.gmail}
                        description={account.email}
                        icon={<Icon name="mail" />}
                        status={props.copy.connected}
                        meta={connectionMeta()}
                        disconnectAction={props.copy.disconnect}
                        manageAction={props.copy.manage}
                        disconnectDisabled={disconnecting() !== null || gmail.busy()}
                        onDisconnect={() => {
                          void confirmDisconnect(account.accountId, account.email, () =>
                            gmail.disconnectAccount(account.accountId),
                          );
                        }}
                        onManage={() => setDialog("gmail")}
                      />
                    )}
                  </For>
                  <OutlookMailConnectedCards
                    controller={outlookMail}
                    copy={props.copy}
                    meta={connectionMeta()}
                    disconnecting={disconnecting() !== null}
                    confirmDisconnect={confirmDisconnect}
                    open={setDialog}
                  />
                  <GoogleWorkspaceConnectedCards
                    controller={googleWorkspace}
                    copy={props.copy}
                    meta={connectionMeta()}
                    disconnecting={disconnecting() !== null}
                    confirmDisconnect={confirmDisconnect}
                    open={setDialog}
                  />
                  <For each={emailAccounts()} keyed={(account) => account[0]}>
                    {(entry) => {
                      const account = createMemo(() => asOptionalRecord(entry()[1]));
                      const title = createMemo(() => {
                        const email = account()?.email;
                        return typeof email === "string" ? email : entry()[0];
                      });
                      const description = createMemo(() => {
                        const host = account()?.host;
                        return typeof host === "string" ? host : undefined;
                      });
                      return (
                        <ConnectedCard
                          title={title()}
                          description={description()}
                          icon={<Icon name="mail" />}
                          status={props.copy.connected}
                          meta={connectionMeta()}
                          disconnectAction={props.copy.disconnect}
                          manageAction={props.copy.manage}
                          disconnectDisabled={disconnecting() !== null}
                          onDisconnect={() => {
                            const [id, value] = entry();
                            const accountTitle = title();
                            void confirmDisconnect(id, accountTitle, () =>
                              removeConfiguredEmailAccount(context, id, value),
                            );
                          }}
                          onManage={() => setDialog("email-manage")}
                        />
                      );
                    }}
                  </For>
                  <Show when={hasPersonalGitHub()}>
                    <ConnectedCard
                      title={props.copy.github}
                      description={githubLogin() ? `@${githubLogin()}` : undefined}
                      icon={<Icon name="github" />}
                      status={
                        githubNeedsAttention() ? props.copy.needsAttention : props.copy.connected
                      }
                      needsAttention={githubNeedsAttention()}
                      meta={connectionMeta()}
                      disconnectAction={props.copy.disconnect}
                      manageAction={props.copy.manage}
                      disconnectDisabled={disconnecting() !== null}
                      onDisconnect={() =>
                        void confirmDisconnect("github", props.copy.github, () =>
                          github.disconnect(),
                        )
                      }
                      onManage={() => setDialog("github")}
                    />
                  </Show>
                  <Show when={firefliesConnected()}>
                    <ConnectedCard
                      title={props.copy.fireflies}
                      description={props.copy.firefliesDescription}
                      icon={<Icon name="sparkles" />}
                      status={props.copy.connected}
                      meta={connectionMeta()}
                      disconnectAction={props.copy.disconnect}
                      manageAction={props.copy.manage}
                      disconnectDisabled={
                        disconnecting() !== null ||
                        !canCallGatewayMethod(
                          context.gateway.snapshot,
                          "mcp.authLogout",
                          "operator.admin",
                        )
                      }
                      onDisconnect={() =>
                        void confirmDisconnect(
                          "fireflies",
                          props.copy.fireflies,
                          disconnectFireflies,
                        )
                      }
                      onManage={() => void connectFireflies()}
                    />
                  </Show>
                  <For each={connectedChannels()}>
                    {(channel) => (
                      <ConnectedCard
                        title={resolveChannelLabel(props.channels, channel)}
                        description={
                          channel === "slack"
                            ? slackUsesPersonalIdentity()
                              ? props.copy.slackPersonalIdentity
                              : props.copy.slackBotIdentity
                            : undefined
                        }
                        icon={channelIcon(channel)}
                        status={
                          resolveChannelHealth(channel, props.channels) === "attention"
                            ? props.copy.needsAttention
                            : props.copy.connected
                        }
                        meta={connectionMeta()}
                        disconnectAction={props.copy.disconnect}
                        manageAction={props.copy.manage}
                        disconnectDisabled={disconnecting() !== null}
                        onDisconnect={() => props.channels.onDisconnect(channel)}
                        onManage={() => props.channels.onShowDetail(channel)}
                      />
                    )}
                  </For>
                </div>
              </Show>
            </section>

            <section
              class="apps-connections__section"
              aria-labelledby="apps-connections-capabilities"
            >
              <div class="apps-connections__section-heading">
                <h2 id="apps-connections-capabilities">{props.copy.capabilities}</h2>
                <span class="apps-connections__catalog-badge">{props.copy.companyCatalog}</span>
              </div>
              <div class="apps-connections__list">
                <Show when={gmail.available()}>
                  <ConnectionRow
                    title={props.copy.gmail}
                    description={props.copy.gmailDescription}
                    icon={<Icon name="mail" />}
                    status={props.copy.multipleAccounts}
                    action={props.copy.add}
                    onAction={() => setDialog("gmail")}
                  />
                </Show>
                <OutlookMailCatalogRow
                  controller={outlookMail}
                  copy={props.copy}
                  open={setDialog}
                />
                <GoogleWorkspaceCatalogRows
                  controller={googleWorkspace}
                  copy={props.copy}
                  open={setDialog}
                />
                <ConnectionRow
                  title={props.copy.mail}
                  description={props.copy.mailDescription}
                  icon={<Icon name="mail" />}
                  status={props.copy.multipleAccounts}
                  action={props.copy.add}
                  onAction={() => setDialog("email-add")}
                />
                <Show when={!channelSnapshotEntryIsActive(channelSnapshot(), "slack")}>
                  <ConnectionRow
                    title={props.copy.slack}
                    description={props.copy.slackDescription}
                    icon={channelIcon("slack")}
                    status={props.copy.notConnected}
                    action={props.copy.connect}
                    onAction={() => openChannel("slack")}
                  />
                </Show>
                <Show when={!hasPersonalGitHub() && !githubUnknown()}>
                  <ConnectionRow
                    title={props.copy.github}
                    description={props.copy.githubDescription}
                    icon={<Icon name="github" />}
                    status={props.copy.notConnected}
                    action={props.copy.connect}
                    onAction={() => setDialog("github")}
                  />
                </Show>
                <Show when={!firefliesConnected()}>
                  <ConnectionRow
                    title={props.copy.fireflies}
                    description={props.copy.firefliesDescription}
                    icon={<Icon name="sparkles" />}
                    status={props.copy.notConnected}
                    action={props.copy.connect}
                    onAction={() => void connectFireflies()}
                  />
                </Show>
                <Show when={!channelSnapshotEntryIsActive(channelSnapshot(), "whatsapp")}>
                  <ConnectionRow
                    title={props.copy.whatsapp}
                    description={props.copy.whatsappDescription}
                    icon={channelIcon("whatsapp")}
                    status={props.copy.notConnected}
                    action={props.copy.connect}
                    onAction={() => openChannel("whatsapp")}
                  />
                </Show>
                <Show when={!channelSnapshotEntryIsActive(channelSnapshot(), "telegram")}>
                  <ConnectionRow
                    title={props.copy.telegram}
                    description={props.copy.telegramDescription}
                    icon={channelIcon("telegram")}
                    status={props.copy.notConnected}
                    action={props.copy.connect}
                    onAction={() => openChannel("telegram")}
                  />
                </Show>
              </div>
            </section>
          </Show>
        </div>
      </SettingsPage>

      <Show when={inlineGitHub() ? null : dialog()} keyed>
        {(currentDialog) => (
          <AppsConnectionsDialog
            current={currentDialog}
            copy={props.copy}
            gmail={gmail}
            outlookMail={outlookMail}
            googleWorkspace={googleWorkspace}
            github={github}
            disconnecting={disconnecting() !== null}
            close={() => {
              gmail.cancelAuthorization();
              outlookMail.cancelAuthorization();
              googleWorkspace.cancelAuthorization();
              setDialog(null);
            }}
            confirmDisconnect={confirmDisconnect}
          />
        )}
      </Show>

      <ChannelConnectionOverlays
        {...props.channels}
        connectionActionCopy={{ disconnect: props.copy.disconnect }}
      />
      <WizardLogin controller={firefliesLogin} options={{ doneMessage: props.copy.connected }} />
    </div>
  );
}

function AppsConnectionsContent(
  props: AppsConnectionsProps,
  host: SolidBridgeElement<AppsConnectionsProps>,
) {
  return (
    <ChannelsPage
      render={(channels) => <AppsConnectionsSurface {...props} channels={channels} host={host} />}
    />
  );
}

export const AppsConnections = defineSolidBridge<AppsConnectionsProps>(
  "openclaw-plugin-apps-connections",
  AppsConnectionsContent,
  {
    properties: {
      title: { default: "", attribute: false },
      subtitle: { default: "", attribute: false },
      copy: { default: emptyAppsConnectionsCopy, attribute: false },
      presented: { default: true, attribute: false },
    },
    propertyChanged: (host, key) => {
      // The router parks this retained surface instead of remounting it. Re-entering the page is
      // an explicit request for fresh external authorization state, even on the same Gateway.
      if (key === "presented" && host.presented) {
        presentationRefreshHandlers.get(host)?.();
      }
    },
  },
);

declare global {
  interface HTMLElementTagNameMap {
    "openclaw-plugin-apps-connections": SolidBridgeElement<AppsConnectionsProps>;
  }
}
