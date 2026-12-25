import "./session-utils-provider.test-support.js";
import path from "node:path";
import { expectDefined } from "@openclaw/normalization-core";
import { afterAll, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { resetConfigRuntimeState, setRuntimeConfigSnapshot } from "../config/config.js";
import type { OpenClawConfig } from "../config/config.js";
import type { InternalSessionEntry, SessionEntry } from "../config/sessions.js";
import { contextBudgetStatusFixture } from "../config/sessions/context-budget.test-support.js";
import {
  listSessionEntriesReadOnly,
  recordInboundSessionMeta,
  replaceSessionEntry,
} from "../config/sessions/session-accessor.js";
import { SESSION_TOTAL_TOKENS_VERSION } from "../config/sessions/types.js";
import type { CronJob } from "../cron/types.js";
import { clearAgentRunContext, registerAgentRunContext } from "../infra/agent-run-registry.js";
import { createEmptyPluginRegistry } from "../plugins/registry-empty.js";
import { resetPluginRuntimeStateForTest, setActivePluginRegistry } from "../plugins/runtime.js";
import { normalizeSessionDeliveryState } from "../utils/delivery-context.shared.js";
import { registerSessionAutomationSource } from "./session-automation-index.js";
import { buildGatewaySessionSnapshot } from "./session-event-payload.js";
import { projectSessionActor } from "./session-identity-projection.js";
import { buildSessionRowFixture, listSessionFixture } from "./session-list.test-support.js";
import { deriveSessionTitle } from "./session-utils-core.js";
import { getSessionDefaults, projectSessionPatchResult } from "./session-utils-model.js";
import { buildSessionListRowMetadataContext } from "./session-utils-projection.js";
import { buildGatewaySessionRow as buildGatewaySessionRowOwner } from "./session-utils-row.js";
import {
  closeSessionSqliteDatabasesForTest,
  createModelDefaultsConfig,
  makeSession,
  withStateDirEnv,
  catalogModel,
} from "./session-utils.test-support.js";
import { applySessionContextWindowPatch } from "./sessions-patch-context-window.js";

const { getSessionProviderArtifactMocks, resetSessionProviderArtifacts } =
  await import("./session-utils-provider.test-support.js");
const providerArtifactMocks = getSessionProviderArtifactMocks();

const mainAgentConfig: OpenClawConfig = { agents: { entries: { main: {} } } };

function imessageEntry(chatType: "direct" | "group", to: string, label: string, from = to) {
  return {
    chatType,
    delivery: normalizeSessionDeliveryState({
      context: { channel: "imessage", to },
      origin: { provider: "imessage", label, from },
    }),
  };
}
function slackChannelEntry(): Partial<SessionEntry> {
  return {
    chatType: "channel",
    groupChannel: "general",
    space: "Acme",
    delivery: normalizeSessionDeliveryState({ context: { channel: "slack", to: "channel:C1" } }),
  };
}

function installConfig(cfg: OpenClawConfig) {
  setRuntimeConfigSnapshot(cfg);
  onTestFinished(() => resetConfigRuntimeState());
}

function listSessions(
  cfg: OpenClawConfig,
  store: Record<string, SessionEntry>,
  opts: Parameters<typeof listSessionFixture>[0]["opts"],
) {
  return listSessionFixture({ cfg, store, opts, storePath: "" });
}

test("projects a channel avatar route without exposing its media-store reference", () => {
  const key = "agent:main:discord:direct:user-1";
  const localReference = "/private/state/media/inbound/avatar.png";
  const cfg: OpenClawConfig = { gateway: { controlUi: { basePath: "/control" } } };
  const avatarEntry = (avatar: string): SessionEntry => ({
    ...makeSession("avatar-session"),
    delivery: normalizeSessionDeliveryState({
      context: { channel: "discord", to: "user:user-1" },
      origin: { provider: "discord", to: "user:user-1", avatar },
    }),
  });
  const readRow = (entry: SessionEntry) =>
    buildGatewaySessionRowOwner({
      cfg,
      agentId: "main",
      storePath: "",
      store: { [key]: entry },
      key,
      entry,
    });
  const row = readRow(avatarEntry(localReference));

  expect(row.channelAvatarUrl).toMatch(
    /^\/control\/__openclaw__\/channel-avatar\/agent%3Amain%3Adiscord%3Adirect%3Auser-1\?v=[A-Za-z0-9_-]{12}$/,
  );
  expect(row.origin).toEqual({ provider: "discord", to: "user:user-1" });
  expect(JSON.stringify(row)).not.toContain(localReference);
  expect(buildGatewaySessionSnapshot({ sessionRow: row })).toMatchObject({
    channelAvatarUrl: row.channelAvatarUrl,
  });

  // A changed backing reference must invalidate browser blob/404 caches.
  const replacedRow = readRow(avatarEntry("/private/state/media/inbound/avatar-2.png"));
  expect(replacedRow.channelAvatarUrl).toBeDefined();
  expect(replacedRow.channelAvatarUrl).not.toBe(row.channelAvatarUrl);
});

type SessionRowFixtureParams = Parameters<typeof buildSessionRowFixture>[0];

function buildGatewaySessionRow(
  params: Omit<SessionRowFixtureParams, "storePath" | "store" | "key"> &
    Partial<Pick<SessionRowFixtureParams, "storePath" | "store" | "key">>,
): ReturnType<typeof buildGatewaySessionRowOwner> {
  const entry = params.entry ?? ({} as SessionEntry);
  const rowContext = buildSessionListRowMetadataContext({
    now: params.now ?? Date.now(),
  });
  return buildSessionRowFixture({
    storePath: "",
    store: {},
    key: "agent:main:main",
    ...params,
    entry,
    rowContext,
    lightweightListRow: params.lightweightListRow ?? true,
  });
}

function setTestActivePluginRegistry(
  registry: Parameters<typeof setActivePluginRegistry>[0],
): void {
  setActivePluginRegistry(registry);
  onTestFinished(resetPluginRuntimeStateForTest);
}

describe("gateway session utils", () => {
  test("projects configured agent identity while tolerating legacy session-key actor ids", () => {
    const cfg = {
      agents: {
        entries: { roboclaw: { identity: { name: "Roboclaw", avatar: "avatar.png" } } },
      },
      gateway: { controlUi: { basePath: "/control" } },
    } as OpenClawConfig;

    expect(projectSessionActor({ type: "agent", id: "roboclaw" }, new Map(), cfg)).toEqual({
      type: "agent",
      id: "roboclaw",
      identity: { type: "agent", id: "roboclaw" },
      label: "Roboclaw",
      avatarUrl: "/control/avatar/roboclaw",
    });
    expect(
      projectSessionActor(
        { type: "agent", id: "agent:roboclaw:discord:channel:123" },
        new Map(),
        cfg,
      ),
    ).toEqual({
      type: "agent",
      id: "agent:roboclaw:discord:channel:123",
      identity: { type: "agent", id: "agent:roboclaw:discord:channel:123" },
    });
  });

  beforeEach(resetSessionProviderArtifacts);

  afterAll(closeSessionSqliteDatabasesForTest);

  test.each([false, true])("projects only an active fallback model (recovered=%s)", (recovered) => {
    const row = buildGatewaySessionRow({
      cfg: createModelDefaultsConfig({
        primary: recovered ? "codex/gpt-5.5" : "ollama/qwen3.5:9b",
      }),
      key: "main",
      entry: {
        sessionId: "fallback-session",
        updatedAt: 1,
        ...(!recovered ? { providerOverride: "codex", modelOverride: "gpt-5.5" } : {}),
        modelProvider: recovered ? "codex" : "ollama",
        model: recovered ? "gpt-5.5" : "qwen3.5:9b",
        fallbackNotice: {
          kind: "active",
          selectedModel: "codex/gpt-5.5",
          activeModel: "ollama/qwen3.5:9b",
        },
      },
    });

    expect(row).toMatchObject({
      modelProvider: "codex",
      model: "gpt-5.5",
      activeModelProvider: recovered ? undefined : "ollama",
      activeModel: recovered ? undefined : "qwen3.5:9b",
    });
  });

  test("projects a running candidate across aliased keys without changing the configured model", () => {
    const runId = "live-model-projection";
    const context = {
      agentId: "main",
      sessionKey: "agent:main:canonical",
      sessionId: "live-model-session",
      activeModel: { provider: "ollama", model: "qwen3.5:9b" },
    };
    registerAgentRunContext(runId, context);
    onTestFinished(() => clearAgentRunContext(runId));
    const row = buildGatewaySessionRow({
      cfg: createModelDefaultsConfig({ primary: "anthropic/claude-sonnet-4-6" }),
      key: "main",
      entry: makeSession(context.sessionId, {
        lastRunId: runId,
        modelProvider: "anthropic",
        model: "claude-sonnet-4-6",
      }),
    });
    expect(row).toMatchObject({
      modelProvider: "anthropic",
      model: "claude-sonnet-4-6",
      activeModelProvider: "ollama",
      activeModel: "qwen3.5:9b",
    });
  });

  test("projects the compact persisted observer digest", () => {
    const expected = {
      runId: "run-1",
      revision: 3,
      updatedAt: 2_000,
      headline: "Wrapping up the implementation",
      health: "wrapping-up" as const,
    };
    const observerDigest = {
      ...expected,
      sessionKey: "agent:main:main",
      assessment: "The focused tests pass.",
      planProgress: { completed: 3, total: 4 },
    };
    const row = buildGatewaySessionRow({
      cfg: createModelDefaultsConfig({ primary: "openai/gpt-5.4" }),
      entry: makeSession("session", { observerDigest }),
    });

    expect(row.observerDigest).toEqual(expected);
    expect(buildGatewaySessionSnapshot({ sessionRow: row }).observerDigest).toEqual(
      row.observerDigest,
    );
  });

  test("Activity lists select newest interactions and completions before the 100-row page", async () => {
    const cfg = createModelDefaultsConfig({ primary: "openai/gpt-5.4" });
    installConfig(cfg);
    const now = Date.now();
    const store: Record<string, SessionEntry> = Object.fromEntries(
      Array.from({ length: 101 }, (_, index) => [
        `session-${index}`,
        makeSession(`session-${index}`, {
          updatedAt: now - index,
          lastActivityAt: now - 10_000 - index,
          ...(index === 0 ? { pinnedAt: now } : {}),
        }),
      ]),
    );
    store["new-completion"] = makeSession("new-completion", {
      updatedAt: now - 100_000,
      lastActivityAt: now - 1,
      lastInteractionAt: now - 200_000,
    });
    store["new-input"] = makeSession("new-input", {
      updatedAt: now - 200_000,
      lastActivityAt: now - 200_000,
      lastInteractionAt: now,
    });
    const original = structuredClone(store);
    const firstPage = await listSessions(cfg, store, { sortBy: "activity" });
    expect(firstPage.sessions.map((row) => row.key)).toEqual([
      "new-input",
      "new-completion",
      ...Array.from({ length: 98 }, (_, index) => `session-${index}`),
    ]);
    expect(firstPage).toMatchObject({ totalCount: 103, nextOffset: 100, hasMore: true });
    const lastPage = await listSessions(cfg, store, {
      sortBy: "activity",
      offset: firstPage.nextOffset ?? 0,
    });
    expect(lastPage.sessions.map((row) => row.key)).toEqual([
      "session-98",
      "session-99",
      "session-100",
    ]);
    expect(lastPage).toMatchObject({ totalCount: 103, nextOffset: null, hasMore: false });
    expect(store).toEqual(original);
    expect(Object.keys(store)).toEqual(Object.keys(original));
  });

  test("Activity time filters use activity age without changing ordinary metadata filters", async () => {
    const cfg = createModelDefaultsConfig({ primary: "openai/gpt-5.4" });
    installConfig(cfg);
    const now = 1_800_000_000_000;
    const cutoff = now - 60 * 60_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    onTestFinished(() => clock.mockRestore());
    const store: Record<string, SessionEntry> = {
      "new-input": makeSession("new-input", {
        updatedAt: cutoff - 1,
        lastActivityAt: cutoff - 1,
        lastInteractionAt: now,
      }),
      "boundary-completion": makeSession("boundary-completion", {
        updatedAt: cutoff - 1,
        lastActivityAt: cutoff,
      }),
      "metadata-only-update": makeSession("metadata-only-update", {
        updatedAt: now,
        lastActivityAt: cutoff - 1,
        lastInteractionAt: cutoff - 2,
      }),
      "legacy-boundary": { sessionId: "legacy-boundary", updatedAt: cutoff },
      "old-session": { sessionId: "old-session", updatedAt: cutoff - 1 },
    };
    const activity = await listSessions(cfg, store, { sortBy: "activity", activeMinutes: 60 });
    expect(activity.sessions.map((row) => row.key)).toEqual([
      "new-input",
      "boundary-completion",
      "legacy-boundary",
    ]);
    expect(activity.totalCount).toBe(3);
    const ordinary = await listSessions(cfg, store, { activeMinutes: 60 });
    expect(ordinary.sessions.map((row) => row.key)).toEqual([
      "metadata-only-update",
      "legacy-boundary",
    ]);
  });

  test("session defaults and rows use the concrete runtime thinking policy", () => {
    const registry = createEmptyPluginRegistry();
    registry.providers = ["anthropic", "claude-cli"].map(
      (id): (typeof registry.providers)[number] => ({
        pluginId: "anthropic",
        source: "test",
        provider: {
          id,
          label: id,
          auth: [],
          resolveThinkingProfile: () =>
            id === "anthropic"
              ? {
                  levels: [{ id: "minimal" }, { id: "medium" }, { id: "adaptive" }],
                  defaultLevel: "adaptive",
                  preserveWhenCatalogReasoningFalse: true,
                }
              : { levels: [{ id: "off" }], defaultLevel: "off" },
        },
      }),
    );
    setTestActivePluginRegistry(registry);

    const cfg = createModelDefaultsConfig({ primary: "anthropic/claude-mythos-5" });
    const catalog = [
      catalogModel("anthropic", "claude-mythos-5", {
        name: "Claude Mythos 5",
        reasoning: false,
        thinkingPolicyProvider: "claude-cli",
      }),
    ];

    for (const value of [
      getSessionDefaults(cfg, catalog),
      buildGatewaySessionRow({ cfg, key: "main", modelCatalog: catalog }),
    ]) {
      expect(value.thinkingLevels?.map((level) => level.id)).toEqual(["off", "ultra"]);
      expect(value.thinkingDefault).toBe("off");
    }
  });

  test("session rows project the selected catalog context window", () => {
    const catalog = [
      catalogModel("window-fixture", "selectable-model", {
        name: "Selectable Model",
        contextWindow: 1_000_000,
        contextWindows: [
          { id: "200k", label: "200K", contextWindow: 200_000 },
          { id: "1m", label: "1M", contextWindow: 1_000_000 },
        ],
        contextWindowDefault: "1m",
      }),
    ];
    const cfg = createModelDefaultsConfig({ primary: "window-fixture/selectable-model" });

    const defaults = getSessionDefaults(cfg, catalog);
    const row = buildGatewaySessionRow({
      cfg,
      entry: { sessionId: "ctx", contextWindow: "200k" } as SessionEntry,
      modelCatalog: catalog,
    });

    expect(defaults).toMatchObject({ contextWindow: "1m", contextTokens: 1_000_000 });
    expect(row).toMatchObject({ contextWindow: "200k", contextTokens: 200_000 });
    expect(row.contextWindows).toEqual(catalog[0]?.contextWindows);
  });

  test.each([{ before: 128_000, after: 32_000, reserve: 20_000 }])(
    "projects the new cap immediately after a $before → $after context selection",
    ({ before, after, reserve }) => {
      const catalog = [
        catalogModel("ollama", "qwen3:8b", {
          name: "Qwen",
          contextWindow: 128_000,
          api: "ollama" as const,
          contextWindows: [
            { id: "32000", label: "32K", contextWindow: 32_000 },
            { id: "128000", label: "128K", contextWindow: 128_000 },
          ],
        }),
      ];
      const cfg = createModelDefaultsConfig({
        primary: "ollama/qwen3:8b",
        agentRuntime: { id: "openclaw" },
      });
      const entry: SessionEntry = {
        sessionId: "session-1",
        updatedAt: 1,
        modelProvider: "ollama",
        model: "qwen3:8b",
        agentHarnessId: "openclaw",
        contextWindow: String(before),
        contextTokens: before,
        contextTokensSource: "runtime",
        contextBudgetStatus: contextBudgetStatusFixture({
          contextTokenBudget: before,
          promptBudgetBeforeReserve: before - reserve,
          reserveTokens: reserve,
          effectiveReserveTokens: reserve,
          estimatedPromptTokens: 1_000,
          remainingPromptBudgetTokens: before - reserve - 1_000,
        }),
      };
      const previousRow = buildGatewaySessionRow({
        cfg,
        entry,
        modelCatalog: catalog,
      });
      expect(previousRow.contextTokens).toBe(before);
      expect(previousRow.agentRuntime?.id).toBe(entry.agentHarnessId);
      const patch = applySessionContextWindowPatch({
        next: entry,
        patch: { key: "agent:main:main", contextWindow: String(after) },
        resolveDefaultModel: () => ({ provider: "ollama", model: "qwen3:8b" }),
        runtimeId: () => "openclaw",
        routeVariants: () => catalog,
        *loadModelCatalog() {
          yield;
          return catalog;
        },
      });
      patch.next();
      expect(patch.next().value).toEqual({ ok: true });
      const row = buildGatewaySessionRow({
        cfg,
        entry,
        modelCatalog: catalog,
      });
      expect(row.contextTokens).toBe(after);
      expect(row.contextBudgetStatus).toBeUndefined();
    },
  );

  test("session rows project automation bindings and event fields forward them", () => {
    const cfg = createModelDefaultsConfig({ primary: "openai/gpt-5.4" });
    registerSessionAutomationSource({
      getJobs: () => [{ id: "job1", enabled: true, sessionTarget: "isolated" } as CronJob],
      getDefaultAgentId: () => "main",
    });
    try {
      const bound = buildGatewaySessionRow({ cfg, key: "agent:main:cron:job1" });
      expect(bound.hasAutomation).toBe(true);
      expect(buildGatewaySessionSnapshot({ sessionRow: bound }).hasAutomation).toBe(true);

      const plain = buildGatewaySessionRow({ cfg, key: "agent:main:other" });
      expect(plain.hasAutomation).toBeUndefined();
      expect(buildGatewaySessionSnapshot({ sessionRow: plain }).hasAutomation).toBe(false);
    } finally {
      registerSessionAutomationSource(null);
    }
  });

  test("session list thinking cache preserves case-distinct model catalog entries", async () => {
    const cfg = createModelDefaultsConfig({ primary: "custom/CaseModel" });
    installConfig(cfg);
    const models = ["CaseModel", "casemodel"];
    const modelCatalog = models.map((id, index) =>
      catalogModel("custom", id, {
        reasoning: true,
        compat: {
          supportedReasoningEfforts: index
            ? ["low", "medium", "high"]
            : ["low", "medium", "high", "xhigh"],
        },
      }),
    );
    const result = await listSessionFixture({
      cfg,
      storePath: "",
      modelCatalog,
      store: Object.fromEntries(
        models.map((model, index) => {
          const key = index ? "lower" : "upper";
          return [
            key,
            makeSession(key, {
              providerOverride: "custom",
              modelOverride: model,
              modelProvider: "custom",
              model,
              updatedAt: 2 - index,
            }),
          ];
        }),
      ),
      opts: {},
    });

    const upper = result.sessions.find((session) => session.key === "upper");
    const lower = result.sessions.find((session) => session.key === "lower");
    expect(upper?.thinkingLevels?.map((level) => level.id)).toContain("xhigh");
    expect(lower?.thinkingLevels?.map((level) => level.id)).not.toContain("xhigh");
  });

  test("session defaults and rows consume provider-policy thinking without catalog", () => {
    providerArtifactMocks.resolveBundledProviderPolicySurface.mockReturnValue({
      resolveThinkingProfile: () => ({
        levels: (["off", "minimal", "low", "medium", "high", "xhigh"] as const).map((id) => ({
          id,
        })),
      }),
    });
    const cfg = createModelDefaultsConfig({ primary: "openai/gpt-5.5" });

    for (const value of [
      getSessionDefaults(cfg),
      buildGatewaySessionRow({ cfg, key: "main", lightweightListRow: false }),
    ]) {
      expect(value.thinkingLevels?.map((level) => level.id)).toContain("xhigh");
    }
  });

  test("strips retired thinking provenance from Gateway patch results", () => {
    const entry = {
      ...makeSession("private-fallback"),
      thinkingLevelSelection: { retired: true },
      modelFallback: {
        prevModel: "gpt-5.6-sol",
        prevProvider: "openai",
        prevThinkingLevelSelection: { retired: true },
        source: "agent-patch",
        ts: 1,
      },
    } as unknown as InternalSessionEntry;
    const result = projectSessionPatchResult({
      preparedAcpMeta: null,
      canonicalKey: "agent:main:main",
      cfg: { agents: { defaults: { model: { primary: "openai/gpt-5.6-sol" } } } },
      entry,
      modelCatalog: [
        catalogModel("openai", "gpt-5.6-sol", { name: "GPT 5.6 Sol", reasoning: true }),
      ],
      storePath: "/tmp/openclaw-sessions.json",
      targetAgentId: "main",
    });

    expect(result.entry.modelFallback).toEqual({
      prevModel: "gpt-5.6-sol",
      prevProvider: "openai",
      source: "agent-patch",
      ts: 1,
    });
    expect(JSON.stringify(result.entry)).not.toContain("thinkingLevelSelection");
  });

  test("projects the private native model instead of outer or observed guesses", async () => {
    const cfg = createModelDefaultsConfig({ primary: "openai/gpt-5.6-sol" });
    installConfig(cfg);
    const entry = (sessionId: string): InternalSessionEntry => ({
      sessionId,
      updatedAt: 1,
      agentHarnessId: "test-native",
      modelSelectionLocked: true,
      modelProvider: "stale-provider",
      model: "stale-model",
    });
    const nativeKey = "agent:main:harness:test-native:native";
    const concreteKey = "agent:main:concrete";
    const native = entry("native-model-row");
    const concrete: InternalSessionEntry = {
      ...entry("concrete-model-row"),
      pluginOwnerId: "test-native",
      providerOverride: "openai",
      modelOverride: "gpt-5.6-sol",
    };
    const store = {
      [nativeKey]: native,
      [concreteKey]: concrete,
    };
    let nativeBound = true;
    const registry = createEmptyPluginRegistry();
    registry.agentHarnesses.push({
      pluginId: "test-native",
      source: "test",
      harness: {
        id: "test-native",
        label: "Native session model owner",
        supports: () => ({ supported: true }),
        runAttempt: async () => {
          throw new Error("session rows must not start a model turn");
        },
        resolveSessionRuntimeOwnership: (params) => {
          params.assertCurrent();
          return nativeBound &&
            params.sessionKey === nativeKey &&
            params.sessionId === native.sessionId
            ? {
                model: "native" as const,
                auth: "native" as const,
                modelRef: { provider: "openai", model: "gpt-5.6-luna" },
              }
            : undefined;
        },
      },
    });
    setTestActivePluginRegistry(registry);
    const rowContext = buildSessionListRowMetadataContext({ now: 1 });
    const readRow = (key: keyof typeof store) =>
      buildGatewaySessionRowOwner({
        cfg,
        agentId: "main",
        storePath: "",
        store,
        key,
        entry: store[key],
        rowContext,
        lightweightListRow: false,
      });
    const nativeRow = readRow(nativeKey);
    expect(nativeRow).toMatchObject({ modelProvider: "openai", model: "gpt-5.6-luna" });
    const matches = await listSessions(cfg, store, { search: "openai/gpt-5.6-luna" });
    expect(matches.sessions.map((row) => row.key)).toEqual([nativeKey]);
    expect(buildGatewaySessionSnapshot({ sessionRow: nativeRow })).toMatchObject({
      modelProvider: "openai",
      model: "gpt-5.6-luna",
    });
    expect(readRow(concreteKey)).toMatchObject({ modelProvider: "openai", model: "gpt-5.6-sol" });
    expect(native.model).toBe("stale-model");
    nativeBound = false;
    expect(readRow(nativeKey)).toMatchObject({ modelProvider: "openai", model: "gpt-5.6-sol" });
  });

  test("session rows preserve fresh zero-token usage", () => {
    const row = buildGatewaySessionRow({
      cfg: {},
      entry: makeSession("fresh-zero-token-session", {
        totalTokens: 0,
        totalTokensFresh: true,
        totalTokensVersion: SESSION_TOTAL_TOKENS_VERSION,
      }),
    });
    expect(row).toMatchObject({ totalTokens: 0, totalTokensFresh: true });
  });

  test.each<[string, Partial<SessionEntry>, string | undefined]>([
    [
      "imessage:direct:+15551234567",
      imessageEntry("direct", "auto:+15551234567", "+15551234567"),
      undefined,
    ],
    ["imessage:direct:Alice", imessageEntry("direct", "imessage:Alice", "Alice"), "Alice"],
    [
      "imessage:group:13",
      {
        ...imessageEntry("group", "chat_id:13", "Group id:13", "imessage:group:13"),
        groupId: "13",
        displayName: "imessage:g-13",
      },
      undefined,
    ],
    ["slack:channel:C1", slackChannelEntry(), "Acme #general"],
    ["slack:channel:C1", { ...slackChannelEntry(), label: "Team room" }, "Team room"],
  ])("projects the display name of %s", (suffix, fields, expected) => {
    const key = `agent:main:${suffix}`;
    const entry = makeSession("display-name", fields);
    const row = buildGatewaySessionRow({
      cfg: mainAgentConfig,
      store: { [key]: entry },
      key,
      entry,
    });
    expect(row.displayName).toBe(expected);
  });

  test("refreshes forum topic titles without replacing sessions or explicit labels", async () => {
    await withStateDirEnv("openclaw-topic-session-title-", async ({ stateDir }) => {
      const storePath = path.join(stateDir, "sessions.json");
      const key = "agent:main:telegram:group:-1001234567890:topic:42";
      const siblingKey = "agent:main:telegram:group:-1001234567890:topic:43";
      const scope = (sessionKey = key) => ({ sessionKey, storePath });
      const readStore = () =>
        Object.fromEntries(
          listSessionEntriesReadOnly({ agentId: "main", storePath }).map(
            ({ sessionKey, entry }) => [sessionKey, entry] as const,
          ),
        );
      const readRow = (store: Record<string, SessionEntry>, sessionKey = key) =>
        buildGatewaySessionRow({
          cfg: mainAgentConfig,
          storePath,
          store,
          key: sessionKey,
          entry: store[sessionKey],
        });
      const update = (
        changes: Partial<Parameters<typeof recordInboundSessionMeta>[0]["ctx"]>,
        sessionKey = key,
      ) =>
        recordInboundSessionMeta({
          ...scope(sessionKey),
          ctx: {
            Provider: "telegram",
            Surface: "telegram",
            ChatType: "group",
            From: "telegram:group:-1001234567890:topic:42",
            To: "telegram:-1001234567890",
            GroupSubject: "Project Team",
            MessageThreadId: 42,
            IsForum: true,
            ...changes,
          },
        });
      for (const sessionKey of [key, siblingKey]) {
        await replaceSessionEntry(
          scope(sessionKey),
          makeSession(sessionKey, { chatType: "group", subject: "Project Team" }),
        );
      }
      await update(
        {
          From: "telegram:group:-1001234567890:topic:43",
          MessageThreadId: 43,
          TopicName: "Releases",
        },
        siblingKey,
      );
      for (const [TopicName, title] of [
        [undefined, "Project Team"],
        ["  ", "Project Team"],
        [" Planning ", "Project Team / Planning"],
        ["Planning", "Project Team / Planning"],
        ["Roadmap", "Project Team / Roadmap"],
      ]) {
        await update({ TopicName });
        await closeSessionSqliteDatabasesForTest();
        const store = readStore();
        expect(store[key]).toMatchObject({ sessionId: key, subject: "Project Team" });
        expect(readRow(store)).toMatchObject({ displayName: title, origin: { threadId: 42 } });
        expect(readRow(store, siblingKey).displayName).toBe("Project Team / Releases");
      }
      const previous = expectDefined(readStore()[key], "topic session before sparse update");
      await update({ GroupSubject: undefined });
      expect(readStore()[key]).toMatchObject({
        subject: previous.subject,
        displayName: previous.displayName,
        topicName: "Roadmap",
      });
      await replaceSessionEntry(scope(), { ...previous, label: "My planning chat" });
      await update({ TopicName: "Next" });
      expect(readRow(readStore()).displayName).toBe("My planning chat");
    });
  });
  test("buildGatewaySessionRow falls back to an opaque group token", () => {
    const key = "agent:main:telegram:group:99";
    const entry = makeSession("group-opaque", {
      chatType: "group",
      delivery: normalizeSessionDeliveryState({ context: { channel: "telegram", to: "group:99" } }),
    });
    expect(
      buildGatewaySessionRow({
        cfg: mainAgentConfig,
        key,
        entry,
        store: { [key]: entry },
      }).displayName,
    ).toMatch(/^telegram:/);
  });

  test("buildGatewaySessionRow projects the session root only for an explicit permission mode", () => {
    const row = (permissionMode?: "workspace") => {
      const name = permissionMode ? "permission" : "ordinary";
      const key = `agent:main:${name}`;
      const entry = makeSession(name, {
        sessionRoot: "/workspace/private",
        ...(permissionMode ? { permissionMode } : {}),
      });
      return buildGatewaySessionRow({ cfg: mainAgentConfig, entry, key, store: { [key]: entry } });
    };
    expect(row()).not.toHaveProperty("sessionRoot");
    expect(row("workspace")).toMatchObject({
      permissionMode: "workspace",
      sessionRoot: "/workspace/private",
    });
  });
});

describe("deriveSessionTitle", () => {
  const entry: SessionEntry = makeSession("abcd1234-5678-90ef-ghij-klmnopqrstuv");
  test.each([
    ["missing entry", undefined, undefined, undefined],
    ["missing message", entry, undefined, undefined],
    ["empty message", entry, "", undefined],
    ["blank message", entry, "   ", undefined],
    ["private first message", entry, "private@example.org", undefined],
    ["long opaque credential", entry, "t".repeat(58), undefined],
    [
      "emoji at the truncation boundary",
      entry,
      `t${"字".repeat(57)}🚀 extra`,
      `T${"字".repeat(57)}…`,
    ],
  ] as const)("derives a title for %s", (_name, session, message, expected) => {
    expect(deriveSessionTitle(session, message)).toBe(expected);
  });
});
