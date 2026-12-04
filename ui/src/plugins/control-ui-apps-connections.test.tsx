/* @vitest-environment jsdom */

import { beforeEach, expect, it, vi } from "vitest";
import { mountSolid } from "../test-helpers/mount-solid.ts";
import { AppsConnections, type AppsConnectionsCopy } from "./control-ui-apps-connections.tsx";

const {
  emailAccountsState,
  gatewayRequest,
  gatewayState,
  gatewaySubscribers,
  githubEnsureVerified,
  githubDisconnect,
  githubRead,
  githubSync,
  githubVerify,
  onDisconnect,
  onShowDetail,
  onStartSetup,
  prepareSignIn,
  resetLogin,
  removeEmailAccount,
  runtimeState,
  startMcpLogin,
  showConfirmation,
} = vi.hoisted(() => ({
  emailAccountsState: { accounts: {} as Record<string, unknown> },
  gatewayRequest: vi.fn(),
  gatewayState: {
    snapshot: { client: null, phase: "disconnected", hello: null, sessionKey: "main" } as Record<
      string,
      unknown
    >,
  },
  gatewaySubscribers: new Set<(snapshot: Record<string, unknown>) => void>(),
  githubEnsureVerified: vi.fn(),
  githubDisconnect: vi.fn(async () => undefined),
  githubRead: vi.fn<
    () => { personal: { state: string; account?: { login: string }; refreshState?: string } }
  >(() => ({ personal: { state: "disconnected" } })),
  githubSync: vi.fn(),
  githubVerify: vi.fn(),
  onDisconnect: vi.fn(),
  onShowDetail: vi.fn(),
  onStartSetup: vi.fn(),
  prepareSignIn: vi.fn(),
  resetLogin: vi.fn(),
  removeEmailAccount: vi.fn(async () => undefined),
  runtimeState: {
    config: {} as Record<string, unknown>,
    patchFromSnapshot: vi.fn(),
  },
  startMcpLogin: vi.fn(async () => null),
  showConfirmation: vi.fn(async () => true),
}));

vi.mock("../components/confirm-dialog.ts", () => ({ showConfirmDialog: showConfirmation }));

vi.mock("../lib/reactive/context.ts", () => ({
  useApplication: () => ({
    gateway: {
      get snapshot() {
        return gatewayState.snapshot;
      },
      subscribe: (listener: (snapshot: Record<string, unknown>) => void) => {
        gatewaySubscribers.add(listener);
        return () => gatewaySubscribers.delete(listener);
      },
    },
    runtimeConfig: {
      state: {},
      ensureLoaded: vi.fn(),
      patchFromSnapshot: runtimeState.patchFromSnapshot,
      subscribe: () => () => undefined,
    },
  }),
}));
vi.mock("../lib/reactive/domain-capabilities.ts", () => ({
  projectRuntimeConfig: () => ({ read: () => ({ state: {} }) }),
}));
vi.mock("../lib/config/config-state-model.ts", () => ({
  currentConfigObject: () => runtimeState.config,
}));
vi.mock("../components/wizard-login-controller.tsx", () => ({
  createWizardLogin: () => ({
    reset: resetLogin,
    runner: { prepareSignIn, startMcpLogin },
  }),
  WizardLogin: () => <div data-surface="fireflies-login" />,
}));
vi.mock("../lib/reactive/domain-github-identity.ts", () => ({
  createGitHubIdentityView: () => ({
    disconnect: githubDisconnect,
    read: githubRead,
    sync: githubSync,
    ensureVerified: githubEnsureVerified,
    verify: githubVerify,
  }),
}));
vi.mock("../pages/profile/email-accounts.tsx", () => ({
  configuredEmailAccounts: () => emailAccountsState.accounts,
  removeConfiguredEmailAccount: removeEmailAccount,
  EmailAccounts: (props: { initialAction?: string; saveSentCopyLabel?: string }) => (
    <div
      data-surface="email"
      data-initial-action={props.initialAction ?? "manage"}
      data-save-sent-label={props.saveSentCopyLabel}
    >
      Email accounts
    </div>
  ),
}));
vi.mock("../features/github-connections/github-connections.tsx", () => ({
  GitHubConnections: (props: { onAuthorizationSucceeded?: () => void }) => (
    <div data-surface="github">
      GitHub account
      <button data-authorize-github onClick={() => props.onAuthorizationSucceeded?.()}>
        Authorize
      </button>
    </div>
  ),
}));
vi.mock("../components/solid/channel-icon.tsx", () => ({
  ChannelIcon: (props: { channelId: string }) => <span data-channel-icon={props.channelId} />,
}));
vi.mock("../pages/channels/view.tsx", () => ({
  ChannelConnectionOverlays: () => <div data-surface="channel-overlays" />,
  resolveChannelLabel: (_props: unknown, channel: string) =>
    ({ slack: "Slack", whatsapp: "WhatsApp", telegram: "Telegram", discord: "Discord" })[channel] ??
    channel,
  resolveChannelOrder: () => ["slack", "whatsapp", "telegram", "discord"],
}));
vi.mock("../pages/channels/channels-page.tsx", () => ({
  ChannelsPage: (props: { render: (channels: unknown) => unknown }) => (
    <>
      {props.render({
        channels: {
          channelsSnapshot: {
            ts: 1,
            channelOrder: ["slack", "whatsapp", "telegram", "discord"],
            channelLabels: {},
            channels: { slack: { configured: true }, whatsapp: {}, telegram: {}, discord: {} },
            channelAccounts: {},
            channelDefaultAccountId: {},
          },
        },
        presentation: { pluginIconUrls: {} },
        onDisconnect,
        onShowDetail,
        onStartSetup,
      })}
    </>
  ),
}));

const copy: AppsConnectionsCopy = {
  myConnections: "My connections",
  capabilities: "Capabilities",
  companyCatalog: "Company catalog",
  mail: "Mail",
  mailDescription: "Manage email accounts",
  gmail: "Gmail",
  gmailDescription: "Connect Gmail with Google OAuth",
  gmailAddAccount: "Add Gmail account",
  gmailPermissionsDescription: "Review and update the Google access for this account.",
  gmailReadPermissions: "Read permissions",
  gmailWritePermissions: "Write permissions",
  gmailSearchAction: "Search emails",
  gmailReadAction: "Read emails",
  gmailDraftAction: "Save drafts",
  gmailSendAction: "Send emails",
  gmailPolicyAllow: "Allow",
  gmailPolicyAsk: "Ask every time",
  gmailPolicyDeny: "Deny",
  gmailExecutionPolicy: "Execution policy",
  gmailGoogleAccess: "Google access",
  gmailAuthorized: "Google authorized",
  gmailNeedsAdditionalAccess: "Needs additional Google access",
  gmailAddAccess: "Add access",
  googleDrive: "Google Drive",
  googleDriveDescription: "Connect Google Drive",
  googleSheets: "Google Sheets",
  googleSheetsDescription: "Connect Google Sheets",
  googleDocs: "Google Docs",
  googleDocsDescription: "Connect Google Docs",
  googleSingleAccount: "One account supported",
  googlePermissionsDescription: "Manage Google access for this service.",
  googleReadPermissions: "Read permissions",
  googleWritePermissions: "Write and delete permissions",
  googleAccessFiles: "Access files",
  googleViewSharing: "View sharing permissions",
  googleManageFiles: "Manage files",
  googleManageSharing: "Manage sharing permissions",
  googleAccessSpreadsheets: "Access spreadsheets",
  googleCreateSpreadsheets: "Create spreadsheets",
  googleEditSpreadsheets: "Edit spreadsheets",
  googleAccessDocuments: "Access documents",
  googleCreateDocuments: "Create documents",
  googleEditDocuments: "Edit documents",
  disconnectAll: "Disconnect all accounts",
  slack: "Slack",
  slackDescription: "Connect Slack",
  slackBotIdentity: "Bot identity",
  slackPersonalIdentity: "Personal account",
  github: "GitHub",
  githubDescription: "Manage my GitHub connection",
  fireflies: "Fireflies",
  firefliesDescription: "Authorize Fireflies",
  whatsapp: "WhatsApp",
  whatsappDescription: "Connect WhatsApp",
  telegram: "Telegram",
  telegramDescription: "Connect Telegram",
  moreChannels: "More channels",
  moreChannelsDescription: "Select another channel",
  connected: "Connected",
  needsAttention: "Needs attention",
  notConnected: "Not connected",
  connect: "Connect",
  add: "Add",
  manage: "Manage",
  view: "View",
  select: "Select",
  multipleAccounts: "Multiple accounts supported",
  selectChannel: "Select a channel",
  lastSynced: "Last synced",
  providedByAskPepio: "provided by Ask Pepio",
  disconnect: "Disconnect…",
  saveToSent: "Save to Sent folder",
};

beforeEach(() => {
  gatewayRequest.mockReset();
  gatewayState.snapshot = {
    client: null,
    phase: "disconnected",
    hello: null,
    sessionKey: "main",
  };
  runtimeState.config = {};
  emailAccountsState.accounts = {};
  runtimeState.patchFromSnapshot.mockReset();
  gatewaySubscribers.clear();
  githubEnsureVerified.mockReset();
  githubDisconnect.mockReset();
  githubDisconnect.mockResolvedValue(undefined);
  githubRead.mockReset();
  githubRead.mockReturnValue({ personal: { state: "disconnected" } });
  githubSync.mockReset();
  githubVerify.mockReset();
  onDisconnect.mockReset();
  prepareSignIn.mockReset();
  resetLogin.mockReset();
  removeEmailAccount.mockReset();
  removeEmailAccount.mockResolvedValue(undefined);
  startMcpLogin.mockReset();
  startMcpLogin.mockResolvedValue(null);
  showConfirmation.mockReset();
  showConfirmation.mockResolvedValue(true);
});

function mountConnections(presented = true) {
  return mountSolid(() => (
    <AppsConnections
      title="Apps & connections"
      subtitle="Connected capabilities"
      copy={copy}
      presented={presented}
    />
  ));
}

it("refreshes GitHub status when the retained page is presented again", async () => {
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read"] },
      server: { connId: "test-connection" },
    },
  };
  const view = mountConnections(false);
  const element = view.container.querySelector(
    "openclaw-plugin-apps-connections",
  ) as HTMLElement & { presented: boolean };

  await vi.waitFor(() => expect(githubEnsureVerified).toHaveBeenCalled());
  expect(githubVerify).not.toHaveBeenCalled();

  element.presented = true;

  await vi.waitFor(() => expect(githubVerify).toHaveBeenCalledOnce());
  view.unmount();
});

function rowByTitle(container: HTMLElement, title: string) {
  const rows = [...container.querySelectorAll<HTMLElement>(".apps-connections__row")];
  const row = rows.find(
    (candidate) => candidate.querySelector(".apps-connections__row-title")?.textContent === title,
  );
  expect(row, `row ${title}`).toBeDefined();
  return row!;
}

function cardByTitle(container: HTMLElement, title: string) {
  const cards = [...container.querySelectorAll<HTMLElement>(".apps-connections__card")];
  const card = cards.find(
    (candidate) => candidate.querySelector(".apps-connections__row-title")?.textContent === title,
  );
  expect(card, `card ${title}`).toBeDefined();
  return card!;
}

it("counts and lists the one connected Slack account", () => {
  onDisconnect.mockClear();
  onShowDetail.mockClear();
  const view = mountConnections();

  expect(view.container.querySelector(".apps-connections__count")?.textContent?.trim()).toBe("1");
  const card = view.container.querySelector(".apps-connections__card");
  expect(card?.textContent).toContain("Slack");
  expect(card?.textContent).toContain("Connected");
  expect(card?.textContent).toContain("Bot identity");
  expect(card?.textContent).toContain("Last synced");
  expect(card?.textContent).toContain("provided by Ask Pepio");
  const actions = [...(card?.querySelectorAll("button") ?? [])];
  expect(actions.map((button) => button.textContent?.trim())).toEqual(["Disconnect…", "Manage"]);
  actions[0]?.click();
  expect(onDisconnect).toHaveBeenCalledWith("slack");
  actions[1]?.click();
  expect(onShowDetail).toHaveBeenCalledWith("slack");
  expect(view.container.querySelectorAll(".apps-connections__catalog-chevron")).toHaveLength(0);
  expect(rowByTitle(view.container, "Mail").querySelector("button")?.textContent).toContain("Add");
  expect(view.container.textContent).not.toContain("Connect Slack");

  view.unmount();
});

it("opens mail and channel setup in the current page", async () => {
  onStartSetup.mockClear();
  const view = mountConnections();

  rowByTitle(view.container, "Mail").querySelector("button")?.click();
  await vi.waitFor(() => {
    expect(
      view.container.querySelector("[data-surface='email']")?.getAttribute("data-initial-action"),
    ).toBe("add");
    expect(
      view.container.querySelector("[data-surface='email']")?.getAttribute("data-save-sent-label"),
    ).toBe("Save to Sent folder");
  });

  rowByTitle(view.container, "WhatsApp").querySelector("button")?.click();
  expect(onStartSetup).toHaveBeenCalledWith("whatsapp");
  expect(view.container.textContent).not.toContain("Channel setup");
  expect(view.container.textContent).not.toContain("How channels work");
  expect(view.container.textContent).not.toContain("Direct-message");

  view.unmount();
});

it("refreshes the GitHub card as soon as authorization succeeds in its dialog", async () => {
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read"] },
      server: { connId: "test-connection" },
    },
  };
  const view = mountConnections();

  rowByTitle(view.container, "GitHub").querySelector("button")?.click();
  await vi.waitFor(() =>
    expect(view.container.querySelector("[data-authorize-github]")).not.toBeNull(),
  );
  githubVerify.mockClear();
  view.container.querySelector<HTMLElement>("[data-authorize-github]")?.click();

  await vi.waitFor(() => expect(githubVerify).toHaveBeenCalledOnce());
  view.unmount();
});

it.each([
  { state: "unavailable", refreshState: "available" },
  { state: "connected", refreshState: "expired" },
  { state: "connected", refreshState: "failed" },
])(
  "keeps a saved GitHub account manageable when authorization needs attention (%j)",
  async (status) => {
    githubRead.mockReturnValue({ personal: { ...status, account: { login: "saved-owner" } } });
    const view = mountConnections();

    const card = cardByTitle(view.container, "GitHub");
    expect(card.textContent).toContain("@saved-owner");
    expect(card.querySelector(".apps-connections__card-status")?.textContent).toBe(
      "Needs attention",
    );
    expect(
      [
        ...view.container.querySelectorAll(".apps-connections__row .apps-connections__row-title"),
      ].map((title) => title.textContent),
    ).not.toContain("GitHub");
    [...card.querySelectorAll("button")].find((button) => button.textContent === "Manage")?.click();
    await vi.waitFor(() => expect(view.container.textContent).toContain("GitHub account"));
    view.unmount();
  },
);

it("confirms email and GitHub disconnects while retaining their settings actions", async () => {
  const email = { email: "owner@example.com", password: { source: "store", id: "EMAIL_KEY" } };
  emailAccountsState.accounts = { work: email };
  githubRead.mockReturnValue({
    personal: { state: "connected", account: { login: "owner" } },
  });
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read", "operator.admin"] },
      server: { connId: "test-connection" },
    },
  };
  const view = mountConnections();

  const emailActions = [
    ...cardByTitle(view.container, "owner@example.com").querySelectorAll("button"),
  ];
  emailActions[0]?.click();
  await vi.waitFor(() =>
    expect(removeEmailAccount).toHaveBeenCalledWith(expect.anything(), "work", email),
  );
  expect(showConfirmation).toHaveBeenCalledOnce();
  emailActions[1]?.click();
  await vi.waitFor(() => expect(view.container.textContent).toContain("Email accounts"));

  const githubActions = [...cardByTitle(view.container, "GitHub").querySelectorAll("button")];
  githubActions[0]?.click();
  await vi.waitFor(() => expect(githubDisconnect).toHaveBeenCalledOnce());
  expect(showConfirmation).toHaveBeenCalledTimes(2);
  githubActions[1]?.click();
  await vi.waitFor(() => expect(view.container.textContent).toContain("GitHub account"));

  view.unmount();
});

it("lists multiple Gmail accounts, hides a duplicate generic account, and disconnects one", async () => {
  emailAccountsState.accounts = {
    duplicate: { email: "first@gmail.com", password: { source: "store", id: "EMAIL_KEY" } },
  };
  let gmailAccounts = [
    {
      accountId: "first",
      email: "first@gmail.com",
      connectedAt: 1,
      updatedAt: 1,
      permissions: { read: true, send: true, manage: false },
      actionPolicies: { search: "allow", read: "allow", draft: "allow", send: "ask" },
    },
    {
      accountId: "second",
      email: "second@gmail.com",
      connectedAt: 2,
      updatedAt: 2,
      permissions: { read: true, send: false, manage: false },
      actionPolicies: { search: "allow", read: "allow", draft: "allow", send: "ask" },
    },
  ];
  gatewayRequest.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === "googleWorkspace.gmail.accounts.list") {
      return { accounts: gmailAccounts };
    }
    if (method === "googleWorkspace.gmail.accounts.disconnect") {
      gmailAccounts = gmailAccounts.filter((account) => account.accountId !== params.accountId);
      return { disconnected: true };
    }
    throw new Error(`Unexpected method: ${method}`);
  });
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read", "operator.admin"] },
      features: {
        methods: [
          "googleWorkspace.gmail.accounts.list",
          "googleWorkspace.gmail.accounts.disconnect",
        ],
      },
      server: { connId: "test-connection" },
    },
  };
  const view = mountConnections();

  await vi.waitFor(() => {
    expect(view.container.textContent).toContain("first@gmail.com");
    expect(view.container.textContent).toContain("second@gmail.com");
  });
  expect(view.container.querySelector(".apps-connections__count")?.textContent?.trim()).toBe("3");
  expect(removeEmailAccount).not.toHaveBeenCalled();
  expect(
    [...view.container.querySelectorAll<HTMLElement>(".apps-connections__card")].filter((card) =>
      card.textContent?.includes("first@gmail.com"),
    ),
  ).toHaveLength(1);

  const firstCard = [
    ...view.container.querySelectorAll<HTMLElement>(".apps-connections__card"),
  ].find((card) => card.textContent?.includes("first@gmail.com"));
  firstCard?.querySelector("button")?.click();
  await vi.waitFor(() => {
    expect(gatewayRequest).toHaveBeenCalledWith("googleWorkspace.gmail.accounts.disconnect", {
      accountId: "first",
    });
    expect(
      gatewayRequest.mock.calls.filter(
        ([method]) => method === "googleWorkspace.gmail.accounts.list",
      ),
    ).toHaveLength(2);
    expect(
      [...view.container.querySelectorAll(".apps-connections__row-title")].filter(
        (title) => title.textContent === "Gmail",
      ),
    ).toHaveLength(2);
  });
  expect(cardByTitle(view.container, "first@gmail.com")).toBeDefined();
  expect(showConfirmation).toHaveBeenCalledOnce();

  view.unmount();
});

it("opens Gmail authorization in a normal browser tab", async () => {
  const authorizationTab = {
    close: vi.fn(),
    location: { href: "about:blank" },
    opener: window,
  } as unknown as WindowProxy;
  const open = vi.spyOn(window, "open").mockReturnValue(authorizationTab);
  gatewayRequest.mockImplementation(async (method: string) => {
    if (method === "googleWorkspace.gmail.accounts.list") {
      return { accounts: [] };
    }
    if (method === "googleWorkspace.gmail.authorize.begin") {
      return {
        flowId: "gmail-flow",
        authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?client_id=test",
        expiresAt: Date.now() + 60_000,
      };
    }
    if (method === "googleWorkspace.gmail.authorize.cancel") {
      return { cancelled: true };
    }
    throw new Error(`Unexpected method: ${method}`);
  });
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read", "operator.admin"] },
      features: {
        methods: [
          "googleWorkspace.gmail.accounts.list",
          "googleWorkspace.gmail.authorize.begin",
          "googleWorkspace.gmail.authorize.cancel",
        ],
      },
      server: { connId: "test-connection" },
    },
  };
  const view = mountConnections();

  const gmailRow = rowByTitle(view.container, "Gmail");
  expect(gmailRow.querySelector("button")?.textContent?.trim()).toBe("Add");
  gmailRow.querySelector("button")?.click();
  await vi.waitFor(() => expect(view.container.textContent).toContain("Add Gmail account"));
  [...view.container.querySelectorAll("button")]
    .find((button) => button.textContent?.trim() === "Add Gmail account")
    ?.click();

  expect(open).toHaveBeenCalledWith("about:blank", "_blank", undefined);
  await vi.waitFor(() => {
    expect(gatewayRequest).toHaveBeenCalledWith("googleWorkspace.gmail.authorize.begin", {
      permissions: ["read", "send"],
    });
    expect(authorizationTab.location.href).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth?client_id=test",
    );
  });

  view.unmount();
});

it("updates per-account Gmail action policy and adds only missing Google access", async () => {
  const authorizationTab = {
    close: vi.fn(),
    location: { href: "about:blank" },
    opener: window,
  } as unknown as WindowProxy;
  vi.spyOn(window, "open").mockReturnValue(authorizationTab);
  let sendPolicy = "ask";
  gatewayRequest.mockImplementation(async (method: string) => {
    if (method === "googleWorkspace.gmail.accounts.list") {
      return {
        accounts: [
          {
            accountId: "first",
            email: "first@gmail.com",
            connectedAt: 1,
            updatedAt: 1,
            permissions: { read: true, send: false, manage: false },
            actionPolicies: {
              search: "allow",
              read: "allow",
              draft: "allow",
              send: sendPolicy,
            },
          },
        ],
      };
    }
    if (method === "googleWorkspace.gmail.policy.update") {
      sendPolicy = "allow";
      return {
        actionPolicies: { search: "allow", read: "allow", draft: "allow", send: "allow" },
      };
    }
    if (method === "googleWorkspace.gmail.authorize.begin") {
      return {
        flowId: "gmail-flow",
        authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?client_id=test",
        expiresAt: Date.now() + 60_000,
      };
    }
    if (method === "googleWorkspace.gmail.authorize.cancel") {
      return { cancelled: true };
    }
    throw new Error(`Unexpected method: ${method}`);
  });
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read", "operator.admin"] },
      features: {
        methods: [
          "googleWorkspace.gmail.accounts.list",
          "googleWorkspace.gmail.authorize.begin",
          "googleWorkspace.gmail.authorize.cancel",
          "googleWorkspace.gmail.policy.update",
        ],
      },
      server: { connId: "test-connection" },
    },
  };
  const view = mountConnections();

  await vi.waitFor(() => expect(view.container.textContent).toContain("first@gmail.com"));
  const gmailCard = [
    ...view.container.querySelectorAll<HTMLElement>(".apps-connections__card"),
  ].find((card) => card.textContent?.includes("first@gmail.com"));
  [...(gmailCard?.querySelectorAll("button") ?? [])]
    .find((button) => button.textContent?.trim() === "Manage")
    ?.click();

  await vi.waitFor(() => {
    expect(view.container.textContent).toContain("Read permissions");
    expect(view.container.textContent).toContain("Write permissions");
  });
  const writePermission = view.container.querySelector<HTMLElement>(
    '[data-gmail-permission="send"]',
  );
  expect(writePermission?.textContent).toContain("Needs additional Google access");
  const select = writePermission?.querySelector("select");
  if (!select) {
    throw new Error("missing Gmail send policy selector");
  }
  select.value = "allow";
  select.dispatchEvent(new Event("change", { bubbles: true }));

  await vi.waitFor(() => {
    expect(gatewayRequest).toHaveBeenCalledWith("googleWorkspace.gmail.policy.update", {
      accountId: "first",
      action: "send",
      decision: "allow",
    });
    expect(gatewayRequest).toHaveBeenCalledWith("googleWorkspace.gmail.authorize.begin", {
      permissions: ["send"],
      accountId: "first",
    });
  });
  view.unmount();
});

it("clears a previous Gmail authorization error when the dialog is reopened", async () => {
  const authorizationTab = {
    close: vi.fn(),
    location: { href: "about:blank" },
    opener: window,
  } as unknown as WindowProxy;
  vi.spyOn(window, "open").mockReturnValue(authorizationTab);
  gatewayRequest.mockImplementation(async (method: string) => {
    if (method === "googleWorkspace.gmail.accounts.list") {
      return { accounts: [] };
    }
    if (method === "googleWorkspace.gmail.authorize.begin") {
      throw new Error("request timed out");
    }
    throw new Error(`Unexpected method: ${method}`);
  });
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read", "operator.admin"] },
      features: {
        methods: ["googleWorkspace.gmail.accounts.list", "googleWorkspace.gmail.authorize.begin"],
      },
      server: { connId: "test-connection" },
    },
  };
  const view = mountConnections();

  rowByTitle(view.container, "Gmail").querySelector("button")?.click();
  await vi.waitFor(() => expect(view.container.textContent).toContain("Add Gmail account"));
  [...view.container.querySelectorAll("button")]
    .find((button) => button.textContent?.trim() === "Add Gmail account")
    ?.click();
  await vi.waitFor(() => expect(view.container.textContent).toContain("request timed out"));

  view.container.querySelector<HTMLButtonElement>("button[aria-label='Close']")?.click();
  rowByTitle(view.container, "Gmail").querySelector("button")?.click();

  await vi.waitFor(() => {
    expect(view.container.textContent).toContain("Add Gmail account");
    expect(view.container.textContent).not.toContain("request timed out");
  });
  view.unmount();
});

it("shows single-account Google Workspace connections and updates local policy without OAuth", async () => {
  let manageFilesPolicy = "ask";
  gatewayRequest.mockImplementation(async (method: string) => {
    if (method === "googleWorkspace.services.get") {
      return {
        connections: {
          drive: {
            service: "drive",
            email: "owner@example.com",
            connectedAt: 1,
            updatedAt: 1,
            googleAuthorized: true,
            actionPolicies: {
              accessFiles: "allow",
              viewSharing: "allow",
              manageFiles: manageFilesPolicy,
              manageSharing: "ask",
            },
          },
        },
      };
    }
    if (method === "googleWorkspace.services.policy.update") {
      manageFilesPolicy = "allow";
      return { actionPolicies: { manageFiles: "allow" } };
    }
    throw new Error(`Unexpected method: ${method}`);
  });
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read", "operator.admin"] },
      features: {
        methods: ["googleWorkspace.services.get", "googleWorkspace.services.policy.update"],
      },
      server: { connId: "test-connection" },
    },
  };
  const view = mountConnections();

  await vi.waitFor(() => expect(view.container.textContent).toContain("owner@example.com"));
  const driveCard = [
    ...view.container.querySelectorAll<HTMLElement>(".apps-connections__card"),
  ].find((card) => card.textContent?.includes("owner@example.com"));
  [...(driveCard?.querySelectorAll("button") ?? [])]
    .find((button) => button.textContent?.trim() === "Manage")
    ?.click();
  await vi.waitFor(() => expect(view.container.textContent).toContain("Manage files"));
  const row = view.container.querySelector<HTMLElement>('[data-google-action="manageFiles"]');
  const select = row?.querySelector("select");
  if (!select) {
    throw new Error("missing Google Drive policy selector");
  }
  select.value = "allow";
  select.dispatchEvent(new Event("change", { bubbles: true }));

  await vi.waitFor(() => {
    expect(gatewayRequest).toHaveBeenCalledWith("googleWorkspace.services.policy.update", {
      service: "drive",
      action: "manageFiles",
      decision: "allow",
    });
  });
  expect(
    gatewayRequest.mock.calls.some(
      ([method]) => method === "googleWorkspace.services.authorize.begin",
    ),
  ).toBe(false);
  view.unmount();
});

it("expands the channel selector inline and starts the selected channel setup", async () => {
  onStartSetup.mockClear();
  const view = mountConnections();

  rowByTitle(view.container, "More channels").querySelector("button")?.click();
  await vi.waitFor(() => expect(view.container.textContent).toContain("Select a channel"));
  rowByTitle(view.container, "Discord").querySelector("button")?.click();
  expect(onStartSetup).toHaveBeenCalledWith("discord");

  view.unmount();
});

it("authorizes the existing Fireflies MCP without adding another server", async () => {
  runtimeState.config = {
    mcp: {
      servers: {
        fireflies: {
          url: "https://api.fireflies.ai/mcp",
          transport: "streamable-http",
          auth: "oauth",
        },
      },
    },
  };
  gatewayRequest.mockResolvedValue({ groups: [], notices: [] });
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read", "operator.admin"] },
      features: { methods: ["tools.effective", "mcp.authLogin"] },
      server: { connId: "test-connection" },
    },
  };
  const view = mountConnections();

  const row = rowByTitle(view.container, "Fireflies");
  expect(row.textContent).toContain("Not connected");
  row.querySelector("button")?.click();

  expect(prepareSignIn).toHaveBeenCalledWith("oauth", "Fireflies");
  expect(startMcpLogin).toHaveBeenCalledWith("fireflies");
  expect(runtimeState.patchFromSnapshot).not.toHaveBeenCalled();
  expect(view.container.querySelectorAll("[data-surface='fireflies-login']")).toHaveLength(1);

  view.unmount();
});

it("offers Fireflies when it is not installed and registers it before authorization", async () => {
  runtimeState.patchFromSnapshot.mockImplementation(async (build) => {
    const request = build(runtimeState.config);
    runtimeState.config = {
      mcp: {
        servers: {
          fireflies: request.options.raw.mcp.servers.fireflies,
        },
      },
    };
    return true;
  });
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read", "operator.admin"] },
      features: { methods: ["mcp.authLogin"] },
      server: { connId: "test-connection" },
    },
  };
  const view = mountConnections();

  const row = rowByTitle(view.container, "Fireflies");
  row.querySelector("button")?.click();

  await vi.waitFor(() => {
    expect(runtimeState.patchFromSnapshot).toHaveBeenCalledOnce();
    expect(startMcpLogin).toHaveBeenCalledWith("fireflies");
  });
  expect(prepareSignIn).toHaveBeenCalledWith("oauth", "Fireflies");

  view.unmount();
});

it("lists an authorized Fireflies MCP as one existing connection", async () => {
  runtimeState.config = {
    mcp: {
      servers: {
        fireflies: {
          url: "https://api.fireflies.ai/mcp",
          transport: "streamable-http",
          auth: "oauth",
        },
      },
    },
  };
  let authorized = true;
  gatewayRequest.mockImplementation(async (method: string) => {
    if (method === "mcp.authStatus") {
      return {
        serverName: "fireflies",
        state: authorized ? "authorized" : "requires-authorization",
      };
    }
    if (method === "mcp.authLogout") {
      authorized = false;
      return { loggedOut: true };
    }
    if (method === "tools.effective") {
      return { groups: [], notices: [] };
    }
    throw new Error(`Unexpected method: ${method}`);
  });
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read", "operator.admin"] },
      features: {
        methods: ["tools.effective", "mcp.authStatus", "mcp.authLogin", "mcp.authLogout"],
      },
      server: { connId: "test-connection" },
    },
  };
  const view = mountConnections();

  await vi.waitFor(() => {
    expect(view.container.querySelector(".apps-connections__count")?.textContent?.trim()).toBe("2");
  });
  const card = cardByTitle(view.container, "Fireflies");
  const actions = [...card.querySelectorAll("button")];
  expect(actions.map((button) => button.textContent?.trim())).toEqual(["Disconnect…", "Manage"]);
  expect(view.container.textContent).not.toContain("Authorize FirefliesNot connected");
  expect(runtimeState.patchFromSnapshot).not.toHaveBeenCalled();

  actions[0]?.click();
  await vi.waitFor(() =>
    expect(gatewayRequest).toHaveBeenCalledWith("mcp.authLogout", { serverName: "fireflies" }),
  );

  view.unmount();
});

it("keeps an authorized Fireflies card visible while its status refreshes", async () => {
  runtimeState.config = {
    mcp: {
      servers: {
        fireflies: {
          url: "https://api.fireflies.ai/mcp",
          transport: "streamable-http",
          auth: "oauth",
        },
      },
    },
  };
  let authReads = 0;
  let finishRefresh: ((value: unknown) => void) | undefined;
  gatewayRequest.mockImplementation((method: string) => {
    if (method !== "mcp.authStatus") {
      throw new Error(`Unexpected method: ${method}`);
    }
    authReads += 1;
    return authReads === 1
      ? Promise.resolve({ serverName: "fireflies", state: "authorized" })
      : new Promise((resolve) => {
          finishRefresh = resolve;
        });
  });
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read", "operator.admin"] },
      features: { methods: ["mcp.authStatus", "mcp.authLogin"] },
      server: { connId: "first-connection" },
    },
  };
  const view = mountConnections();
  await vi.waitFor(() =>
    expect(view.container.textContent).toContain("FirefliesAuthorize Fireflies"),
  );

  gatewayState.snapshot = {
    ...gatewayState.snapshot,
    hello: {
      ...(gatewayState.snapshot.hello as Record<string, unknown>),
      server: { connId: "second-connection" },
    },
  };
  for (const listener of gatewaySubscribers) {
    listener(gatewayState.snapshot);
  }
  await vi.waitFor(() => expect(authReads).toBe(2));

  expect(view.container.querySelector(".apps-connections__count")?.textContent?.trim()).toBe("2");
  expect(view.container.textContent).not.toContain("Authorize FirefliesNot connected");

  finishRefresh?.({ serverName: "fireflies", state: "authorized" });
  view.unmount();
});

it("adopts a GitHub authorization when the profile arrives on a reused gateway snapshot", async () => {
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    selfUser: undefined,
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read"] },
      server: { connId: "test-connection" },
    },
  };
  const view = mountConnections();

  await vi.waitFor(() => {
    expect(githubSync).toHaveBeenLastCalledWith(
      expect.objectContaining({
        connected: true,
        target: { kind: "personal", profileId: "test-connection" },
        statusReadable: true,
      }),
    );
  });

  gatewayState.snapshot.selfUser = { id: "profile-user" };
  for (const listener of gatewaySubscribers) {
    listener(gatewayState.snapshot);
  }

  await vi.waitFor(() => {
    expect(githubSync).toHaveBeenLastCalledWith(
      expect.objectContaining({
        connected: true,
        target: { kind: "personal", profileId: "profile-user" },
        statusReadable: true,
      }),
    );
  });

  view.unmount();
});
