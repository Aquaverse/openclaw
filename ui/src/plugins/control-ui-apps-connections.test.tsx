/* @vitest-environment jsdom */

import { beforeEach, expect, it, vi } from "vitest";
import { authorizationCode } from "../features/github-connections/github-identity-harness.test-support.ts";
import { createGitHubIdentityView } from "../lib/reactive/domain-github-identity.ts";
import { mountSolid } from "../test-helpers/mount-solid.ts";
import {
  appsConnectionsTestCopy as copy,
  gmailAccountFixture,
  gmailActionPolicies,
} from "./control-ui-apps-connections.test-fixtures.ts";
import { rowByTitle, cardByTitle } from "./control-ui-apps-connections.test-support.tsx";
import { AppsConnections } from "./control-ui-apps-connections.tsx";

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
  createGitHubIdentityView: vi.fn(() => ({
    disconnect: githubDisconnect,
    read: githubRead,
    sync: githubSync,
    ensureVerified: githubEnsureVerified,
    verify: githubVerify,
  })),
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
vi.mock("../features/github-connections/github-identity-view.tsx", () => ({
  GitHubVerification: () => null,
  GitHubConnectionError: () => null,
  GitHubConnectionSetup: (props: { identity: { startAuthorization: () => void } }) => (
    <div data-surface="github">
      GitHub account
      <button data-authorize-github onClick={() => props.identity.startAuthorization()}>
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
vi.mock("../pages/channels/channels-page.tsx", async () => {
  const { createChannelsPageFixture } =
    await import("./control-ui-apps-connections.test-support.tsx");
  return { ChannelsPage: createChannelsPageFixture({ onDisconnect, onShowDetail, onStartSetup }) };
});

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

function connectAdmin(methods: string[]) {
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read", "operator.admin"] },
      features: { methods },
      server: { connId: "test-connection" },
    },
  };
}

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

it("publishes the initial cards together and joins overlapping presentation reads", async () => {
  const pending = Promise.withResolvers<{ accounts: never[] }>();
  gatewayRequest.mockReturnValue(pending.promise);
  connectAdmin(["googleWorkspace.gmail.accounts.list"]);
  const view = mountConnections(false);
  const element = view.container.querySelector(
    "openclaw-plugin-apps-connections",
  ) as HTMLElement & { presented: boolean };
  await vi.waitFor(() => expect(gatewayRequest).toHaveBeenCalled());
  element.presented = true;
  expect(view.container.querySelector("#apps-connections-pending")).not.toBeNull();
  expect(view.container.querySelector(".apps-connections__count")).toBeNull();
  pending.resolve({ accounts: [] });
  await vi.waitFor(() => expect(view.container.textContent).toContain("Slack"));
  expect(
    gatewayRequest.mock.calls.filter(
      ([method]) => method === "googleWorkspace.gmail.accounts.list",
    ),
  ).toHaveLength(1);
  view.unmount();
});

it("reveals other cards during a slow read and ignores the previous account's late response", async () => {
  const old = Promise.withResolvers<unknown>();
  const account = (id: string) => ({
    accounts: [
      gmailAccountFixture({ accountId: id, email: id + "@example.com", sendPolicy: "ask" }),
    ],
  });
  gatewayRequest.mockReturnValueOnce(old.promise).mockResolvedValue(account("next"));
  connectAdmin(["googleWorkspace.gmail.accounts.list"]);
  gatewayState.snapshot.selfUser = { id: "previous" };
  const view = mountConnections();
  try {
    await vi.waitFor(() => expect(view.container.textContent).toContain("Slack"), {
      timeout: 2000,
    });
    gatewayState.snapshot.selfUser = { id: "next" };
    for (const listener of gatewaySubscribers) {
      listener(gatewayState.snapshot);
    }
    await vi.waitFor(() => expect(view.container.textContent).toContain("next@example.com"));
    old.resolve(account("previous"));
    await old.promise;
    await Promise.resolve();
    expect(view.container.textContent).not.toContain("previous@example.com");
    expect(view.container.textContent).toContain("next@example.com");
  } finally {
    view.unmount();
  }
});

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
  expect(actions.map((button) => button.getAttribute("aria-label"))).toEqual([
    "Disconnect… Slack",
    "Manage Slack",
  ]);
  actions[0]?.click();
  expect(onDisconnect).toHaveBeenCalledWith("slack");
  actions[1]?.click();
  expect(onShowDetail).toHaveBeenCalledWith("slack");
  expect(view.container.querySelectorAll(".apps-connections__catalog-chevron")).toHaveLength(0);
  expect(rowByTitle(view.container, "Mail").querySelector("button")?.textContent).toContain("Add");
  expect(view.container.textContent).not.toContain("Connect Slack");

  view.unmount();
});

it("hides Google Workspace and Outlook when their plugins expose no connection methods", () => {
  gatewayState.snapshot = {
    client: { request: gatewayRequest },
    phase: "connected",
    sessionKey: "main",
    hello: {
      auth: { role: "operator", scopes: ["operator.read"] },
      features: { methods: [] },
      server: { connId: "test-connection" },
    },
  };
  const view = mountConnections();
  const titles = [
    ...view.container.querySelectorAll<HTMLElement>(".apps-connections__row-title"),
  ].map((title) => title.textContent);

  expect(titles).not.toContain("Gmail");
  expect(titles).not.toContain("Google Drive");
  expect(titles).not.toContain("Google Sheets");
  expect(titles).not.toContain("Google Docs");
  expect(titles).not.toContain("Outlook Mail");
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

it.each(["retained", "remounted"])(
  "finishes pending GitHub authorization when returning to a %s connections page",
  async (mode) => {
    const actual = await vi.importActual<
      typeof import("../lib/reactive/domain-github-identity.ts")
    >("../lib/reactive/domain-github-identity.ts");
    vi.mocked(createGitHubIdentityView).mockImplementationOnce(actual.createGitHubIdentityView);
    let pending = false;
    const device = { ...authorizationCode, pollAfterMs: 10 };
    const accepted = Promise.withResolvers<unknown>();
    gatewayRequest.mockImplementation(async (method: string) => {
      if (method === "users.github.status") {
        return {
          personal: { state: "disconnected", account: null, pending: pending ? device : null },
          system: null,
        };
      }
      if (method === "users.github.authorize.start") {
        pending = true;
        return device;
      }
      if (method === "users.github.authorize.cancel") {
        pending = false;
        return { cancelled: true };
      }
      if (method === "users.github.authorize.poll") {
        return accepted.promise;
      }
      return undefined;
    });
    gatewayState.snapshot = {
      client: { request: gatewayRequest },
      phase: "connected",
      sessionKey: "main",
      hello: {
        auth: { role: "operator", scopes: ["operator.read"] },
        server: { connId: "test-connection" },
      },
    };
    let view = mountConnections();

    (await vi.waitFor(() => rowByTitle(view.container, "GitHub"))).querySelector("button")?.click();
    await vi.waitFor(() =>
      expect(view.container.querySelector("[data-authorize-github]")).not.toBeNull(),
    );
    view.container.querySelector<HTMLElement>("[data-authorize-github]")?.click();

    await vi.waitFor(() =>
      expect(gatewayRequest.mock.calls.some(([m]) => m === "users.github.authorize.start")).toBe(
        true,
      ),
    );
    view.container.querySelector<HTMLButtonElement>(".oc-dialog__close")?.click();
    await vi.waitFor(() =>
      expect(view.container.querySelector("[data-authorize-github]")).toBeNull(),
    );
    if (mode === "remounted") {
      view.unmount();
      vi.mocked(createGitHubIdentityView).mockImplementationOnce(actual.createGitHubIdentityView);
      view = mountConnections();
    } else {
      const page = view.container.querySelector("openclaw-plugin-apps-connections")!;
      page.presented = false;
      page.presented = true;
    }
    expect(pending).toBe(true);
    accepted.resolve({
      status: "success",
      personal: { state: "connected", account: { login: "fixture-owner" } },
    });
    await vi.waitFor(
      () => expect(cardByTitle(view.container, "GitHub").textContent).toContain("@fixture-owner"),
      { timeout: 4000 },
    );
    view.unmount();
  },
);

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
  await vi.waitFor(() =>
    expect(view.container.querySelector("#apps-connections-mine")).toBeTruthy(),
  );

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
  expect(showConfirmation).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringMatching(/scheduled.*credentials.*token/i) }),
  );
  githubActions[1]?.click();
  await vi.waitFor(() => expect(view.container.textContent).toContain("GitHub account"));

  view.unmount();
});

it("lists multiple Gmail accounts, hides a duplicate generic account, and disconnects one", async () => {
  emailAccountsState.accounts = {
    duplicate: { email: "first@gmail.com", password: { source: "store", id: "EMAIL_KEY" } },
  };
  let gmailAccounts = [
    gmailAccountFixture({ accountId: "first", email: "first@gmail.com", sendAccess: true }),
    {
      ...gmailAccountFixture({ accountId: "second", email: "second@gmail.com", connectedAt: 2 }),
      refreshFailed: true,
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
  connectAdmin([
    "googleWorkspace.gmail.accounts.list",
    "googleWorkspace.gmail.accounts.disconnect",
  ]);
  const view = mountConnections();

  await vi.waitFor(() => {
    expect(view.container.textContent).toContain("first@gmail.com");
    expect(view.container.textContent).toContain("second@gmail.com");
  });
  expect(view.container.querySelector(".apps-connections__count")?.textContent?.trim()).toBe("3");
  expect(removeEmailAccount).not.toHaveBeenCalled();
  const cards = [...view.container.querySelectorAll<HTMLElement>(".apps-connections__card")];
  const first = cards.filter((card) => card.textContent?.includes("first@gmail.com"));
  expect(first).toHaveLength(1);
  expect(first[0]?.textContent).not.toContain(copy.googleRefreshFailed);
  const second = cards.find((card) => card.textContent?.includes("second@gmail.com"));
  expect(second?.textContent).toContain(copy.googleRefreshFailed);
  second?.querySelector<HTMLButtonElement>('[aria-label="Manage Gmail"]')?.click();
  await vi.waitFor(() =>
    expect(
      view.container.querySelector(".apps-connections__gmail-permissions [role=alert]")
        ?.textContent,
    ).toContain(copy.googleRefreshFailed),
  );
  first[0]?.querySelector("button")?.click();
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
  connectAdmin([
    "googleWorkspace.gmail.accounts.list",
    "googleWorkspace.gmail.authorize.begin",
    "googleWorkspace.gmail.authorize.cancel",
  ]);
  const view = mountConnections();
  await vi.waitFor(() =>
    expect(view.container.querySelector("#apps-connections-mine")).toBeTruthy(),
  );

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

it("updates Gmail policy without OAuth and adds missing Google access only on request", async () => {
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
          gmailAccountFixture({
            accountId: "first",
            email: "first@gmail.com",
            sendPolicy: sendPolicy === "allow" ? "allow" : "ask",
          }),
        ],
      };
    }
    if (method === "googleWorkspace.gmail.policy.update") {
      sendPolicy = "allow";
      return {
        actionPolicies: gmailActionPolicies("allow"),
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
  connectAdmin([
    "googleWorkspace.gmail.accounts.list",
    "googleWorkspace.gmail.authorize.begin",
    "googleWorkspace.gmail.authorize.cancel",
    "googleWorkspace.gmail.policy.update",
  ]);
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
    expect(view.container.textContent).toContain("Write and delete permissions");
    expect(view.container.textContent).toContain("Access drafts");
    expect(view.container.textContent).toContain(
      "Apply or remove existing labels (creation unavailable)",
    );
    expect(view.container.textContent).toContain("Mark as read or unread");
    expect(view.container.textContent).toContain("Import emails");
    expect(view.container.textContent).toContain("Move emails to or from trash");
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
  });
  expect(
    gatewayRequest.mock.calls.some(
      ([method]) => method === "googleWorkspace.gmail.authorize.begin",
    ),
  ).toBe(false);

  let addAccessButton: HTMLButtonElement | undefined;
  await vi.waitFor(() => {
    const refreshedWritePermission = view.container.querySelector<HTMLElement>(
      '[data-gmail-permission="send"]',
    );
    addAccessButton = [...(refreshedWritePermission?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent?.trim() === "Add access",
    );
    expect(addAccessButton?.disabled).toBe(false);
  });
  addAccessButton?.click();
  await vi.waitFor(() => {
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
  connectAdmin(["googleWorkspace.gmail.accounts.list", "googleWorkspace.gmail.authorize.begin"]);
  const view = mountConnections();
  await vi.waitFor(() =>
    expect(view.container.querySelector("#apps-connections-mine")).toBeTruthy(),
  );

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

it("shows Muse-aligned Google Workspace actions and updates local policy without OAuth", async () => {
  let updateSharedFilesPolicy = "ask";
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
              createPrivateFiles: "allow",
              createSharedFiles: "ask",
              updatePrivateFiles: "allow",
              updateSharedFiles: updateSharedFilesPolicy,
              trashFiles: "allow",
              manageSharing: "ask",
              deleteFiles: "allow",
            },
          },
        },
      };
    }
    if (method === "googleWorkspace.services.policy.update") {
      updateSharedFilesPolicy = "allow";
      return { actionPolicies: { updateSharedFiles: "allow" } };
    }
    throw new Error(`Unexpected method: ${method}`);
  });
  connectAdmin(["googleWorkspace.services.get", "googleWorkspace.services.policy.update"]);
  const view = mountConnections();

  await vi.waitFor(() => expect(view.container.textContent).toContain("owner@example.com"));
  const catalogTitles = [
    ...view.container.querySelectorAll<HTMLElement>(
      ".apps-connections__row .apps-connections__row-title",
    ),
  ].map((title) => title.textContent);
  expect(catalogTitles).not.toContain("Google Drive");
  expect(catalogTitles).toContain("Google Sheets");
  expect(catalogTitles).toContain("Google Docs");
  const driveCard = [
    ...view.container.querySelectorAll<HTMLElement>(".apps-connections__card"),
  ].find((card) => card.textContent?.includes("owner@example.com"));
  [...(driveCard?.querySelectorAll("button") ?? [])]
    .find((button) => button.textContent?.trim() === "Manage")
    ?.click();
  await vi.waitFor(() => expect(view.container.textContent).toContain("Update shared files"));
  expect(view.container.textContent).toContain("Create or upload private files");
  expect(view.container.textContent).toContain("Delete files permanently");
  const row = view.container.querySelector<HTMLElement>('[data-google-action="updateSharedFiles"]');
  const select = row?.querySelector("select");
  if (!select) {
    throw new Error("missing Google Drive policy selector");
  }
  select.value = "allow";
  select.dispatchEvent(new Event("change", { bubbles: true }));

  await vi.waitFor(() => {
    expect(gatewayRequest).toHaveBeenCalledWith("googleWorkspace.services.policy.update", {
      service: "drive",
      action: "updateSharedFiles",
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

it("hides the additional channel selector from work capabilities", () => {
  const view = mountConnections();

  expect(view.container.textContent).not.toContain("More channels");
  expect(view.container.textContent).not.toContain("Select a channel");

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
  connectAdmin(["tools.effective", "mcp.authLogin"]);
  const view = mountConnections();
  await vi.waitFor(() =>
    expect(view.container.querySelector("#apps-connections-mine")).toBeTruthy(),
  );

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
  connectAdmin(["mcp.authLogin"]);
  const view = mountConnections();
  await vi.waitFor(() =>
    expect(view.container.querySelector("#apps-connections-mine")).toBeTruthy(),
  );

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
  connectAdmin(["tools.effective", "mcp.authStatus", "mcp.authLogin", "mcp.authLogout"]);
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
