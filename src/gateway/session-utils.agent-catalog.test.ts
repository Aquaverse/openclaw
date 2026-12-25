import fs from "node:fs";
import "./session-utils-provider.test-support.js";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import type { OpenClawConfig } from "../config/config.js";
import type { SessionEntry } from "../config/sessions.js";
import type { GatewayModelCatalogSnapshot } from "./server-model-catalog.types.js";
import { listSessionFixture } from "./session-list.test-support.js";
import { resolveGatewayModelSupportsImages } from "./session-utils-model.js";
import { listAgentsForGateway } from "./session-utils-store.js";
import {
  closeSessionSqliteDatabasesForTest,
  createModelDefaultsConfig,
  createSingleAgentAvatarConfig,
  makeSession,
  useSessionStoreFixture,
  withStateDirEnv,
  catalogModel,
} from "./session-utils.test-support.js";

const { resetSessionProviderArtifacts } = await import("./session-utils-provider.test-support.js");

function createSymlinkOrSkip(targetPath: string, linkPath: string): boolean {
  try {
    fs.symlinkSync(targetPath, linkPath);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (process.platform === "win32" && (code === "EPERM" || code === "EACCES")) {
      return false;
    }
    throw error;
  }
}

describe("gateway agent catalog", () => {
  beforeEach(resetSessionProviderArtifacts);

  afterAll(closeSessionSqliteDatabasesForTest);

  test("listAgentsForGateway rejects avatar symlink escapes outside workspace", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "session-utils-avatar-outside-"));
    const workspace = path.join(root, "workspace");
    fs.mkdirSync(workspace, { recursive: true });
    const outsideFile = path.join(root, "outside.txt");
    fs.writeFileSync(outsideFile, "top-secret", "utf8");
    const linkPath = path.join(workspace, "avatar-link.png");
    if (!createSymlinkOrSkip(outsideFile, linkPath)) {
      return;
    }

    const cfg = createSingleAgentAvatarConfig(workspace);

    const result = await listAgentsForGateway(cfg);
    expect(result.agents[0]?.identity?.avatarUrl).toBeUndefined();
  });

  test.each(["local", "data"])("keeps %s avatar bytes out of browser agent rows", async (kind) => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "session-utils-browser-avatar-"));
    onTestFinished(() => fs.rmSync(workspace, { recursive: true, force: true }));
    const dataUrl = `data:image/png;base64,${Buffer.from("avatar").toString("base64")}`;
    fs.writeFileSync(path.join(workspace, "avatar-link.png"), "avatar");
    const cfg = createSingleAgentAvatarConfig(workspace);
    if (kind === "data") {
      cfg.agents!.entries!.main!.identity!.avatar = dataUrl;
    }
    const browser = await listAgentsForGateway(cfg, { httpAvatarBasePath: "/control" });
    expect(browser.agents[0]?.identity?.avatarUrl).toMatch(
      /^\/control\/avatar\/main\?v=[a-f0-9]+$/,
    );
    expect(browser.agents[0]?.identity?.avatar).toBe(browser.agents[0]?.identity?.avatarUrl);
    expect(JSON.stringify(browser)).not.toContain(dataUrl);
    expect((await listAgentsForGateway(cfg)).agents[0]?.identity?.avatarUrl).toBe(dataUrl);
  });

  test("listAgentsForGateway preserves canonical roster kinds", async () => {
    await withStateDirEnv("openclaw-agent-list-kinds-", async ({ stateDir }) => {
      fs.mkdirSync(path.join(stateDir, "agents", "openclaw"), { recursive: true });
      fs.mkdirSync(path.join(stateDir, "agents", "research"), { recursive: true });

      const result = await listAgentsForGateway({}, { includeSystem: true });

      expect(result.agents.map(({ id, kind }) => ({ id, kind }))).toEqual([
        { id: "main", kind: "agent" },
        { id: "openclaw", kind: "system" },
        { id: "research", kind: "agent" },
      ]);
    });
  });

  test("listAgentsForGateway uses the model catalog for per-agent thinking metadata", async () => {
    const cfg: OpenClawConfig = {
      session: { mainKey: "main" },
      agents: {
        defaults: { model: { primary: "local/custom-reasoner" } },
        entries: { main: {}, work: {}, missing: {} },
      },
    };
    const catalogEntry = catalogModel("local", "custom-reasoner", { name: "Custom Reasoner" });
    const disabledCatalog = [{ ...catalogEntry, reasoning: false }];
    const enabledCatalog = [{ ...catalogEntry, reasoning: true }];

    const result = await listAgentsForGateway(cfg, {
      modelCatalogByAgentId: new Map([
        ["main", { entries: disabledCatalog }],
        ["work", { entries: enabledCatalog }],
        ["missing", undefined],
      ]),
    });
    const agentsById = new Map(result.agents.map((agent) => [agent.id, agent]));

    expect(agentsById.get("main")?.thinkingLevels?.map((level) => level.id)).toEqual([
      "off",
      "ultra",
    ]);
    expect(agentsById.get("work")?.thinkingDefault).toBe("medium");
    expect(agentsById.get("work")?.thinkingLevels?.map((level) => level.id)).toContain("medium");
    expect(agentsById.get("missing")?.thinkingLevels?.map((level) => level.id)).toContain("high");
  });

  describe("listAgentsForGateway resolved model projection", () => {
    test("publishes one resolved identity for model, runtime, and thinking capabilities", async () => {
      const cfg = {
        agents: {
          defaults: {
            model: {
              primary: "sol-projection",
              fallbacks: ["openai/gpt-5.6-luna"],
            },
            models: {
              "openai/gpt-5.6-sol": {
                alias: "sol-projection",
                agentRuntime: { id: "codex" },
              },
            },
          },
          entries: { main: {} },
        },
      } as OpenClawConfig;
      const catalog = [
        catalogModel("openai", "gpt-5.6-sol", { name: "GPT-5.6 Sol", reasoning: true }),
      ];

      const agent = (
        await listAgentsForGateway(cfg, {
          modelCatalogByAgentId: new Map([["main", { entries: catalog }]]),
        })
      ).agents[0];

      expect(agent).toMatchObject({
        model: {
          primary: "openai/gpt-5.6-sol",
          fallbacks: ["openai/gpt-5.6-luna"],
        },
        agentRuntime: { id: "codex", source: "model" },
        thinkingDefault: "medium",
      });
      expect(agent?.thinkingLevels?.map((level) => level.id)).toEqual([
        "off",
        "minimal",
        "low",
        "medium",
        "high",
        "ultra",
      ]);
      expect(agent?.thinkingOptions).toEqual(agent?.thinkingLevels?.map((level) => level.label));
    });
  });
});

describe("session list selected model display", () => {
  const fixtureStorePath = useSessionStoreFixture("openclaw-session-model-list-");

  test("searches a selected agent's global row in an ownerless explicit fleet", async () => {
    const now = Date.now();
    const result = await listSessionFixture({
      cfg: {
        agents: {
          ownership: "explicit",
          defaults: { model: { primary: "openai/gpt-5.4" } },
          entries: {
            main: { model: { primary: "openai/gpt-5.4" } },
            work: { model: { primary: "anthropic/claude-opus-4-6" } },
          },
        },
      } as OpenClawConfig,
      storePath: fixtureStorePath(),
      store: {
        global: makeSession("global", { updatedAt: now }),
      },
      opts: { agentId: "work", includeGlobal: true, search: "claude-opus" },
    });

    expect(result.sessions).toMatchObject([
      {
        key: "global",
        agentId: "work",
        modelProvider: "anthropic",
        model: "claude-opus-4-6",
      },
    ]);
  });

  test("filters phantom agent store placeholder rows from session lists", async () => {
    const now = Date.now();
    const result = await listSessionFixture({
      cfg: createModelDefaultsConfig({ primary: "openai/gpt-5.4" }),
      storePath: fixtureStorePath(),
      store: {
        "agent:main:sessions": {} as SessionEntry,
        "agent:main:main": makeSession("sess-main", { updatedAt: now }),
      },
      opts: {},
    });

    expect(result.sessions.map((session) => session.key)).toEqual(["agent:main:main"]);
  });
});

describe("resolveGatewayModelSupportsImages", () => {
  type Model = GatewayModelCatalogSnapshot["entries"][number];
  type Facts = Partial<GatewayModelCatalogSnapshot>;
  type Provider = NonNullable<NonNullable<OpenClawConfig["models"]>["providers"]>[string];
  const configuredProvider = (
    baseUrl: string,
    models: Provider["models"] = [],
  ): OpenClawConfig => ({
    models: { providers: { openai: { baseUrl, models } } },
  });
  const vision: Model = catalogModel("openai", "gpt-5.4", {
    name: "GPT-5.4",
    input: ["text", "image"],
  });
  const baseUrl = "https://api.openai.com/v1";
  const routeVision = (api: "openai-completions" | "openai-responses", url = baseUrl) => ({
    ...vision,
    api,
    baseUrl: url,
  });
  const textOnly = (model: Model): Model => ({ ...model, input: ["text"] });
  const runtimeModel = catalogModel("openrouter", "vendor/runtime-vision-model", {
    name: "Runtime Vision Model",
    input: ["text", "image"],
  });
  const snapshot = (facts: Facts): GatewayModelCatalogSnapshot => ({
    agentId: "qa",
    agentDir: "/tmp/gateway-model-capability-agent",
    workspaceDir: "/tmp/gateway-model-capability-workspace",
    catalogComplete: false,
    config: {},
    entries: [],
    routeVariants: [],
    ...facts,
  });

  test.each<{
    name: string;
    facts: Facts | Error;
    full?: Facts;
    model?: string;
    provider?: string | null;
    expected?: boolean;
    modes?: boolean[];
  }>([
    {
      name: "discovers live capabilities after provisional text-only metadata",
      facts: { entries: [textOnly(runtimeModel)] },
      full: { entries: [runtimeModel] },
      model: runtimeModel.id,
      provider: runtimeModel.provider,
      expected: true,
    },
    {
      name: "does not rediscover a complete catalog missing the requested row",
      facts: { catalogComplete: true },
      model: "vendor/runtime-text-model",
      provider: "openrouter",
      modes: [true],
    },
    {
      name: "repairs stale text-only metadata with same-agent static vision",
      facts: { entries: [textOnly(vision)], staticEntries: [vision] },
      expected: true,
      modes: [true],
    },
    {
      name: "honors explicitly configured text-only input",
      facts: {
        config: configuredProvider(baseUrl, [
          {
            id: vision.id,
            name: "Text only",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128_000,
            maxTokens: 4_096,
          },
        ]),
        entries: [textOnly({ ...vision, baseUrl })],
        staticEntries: [{ ...vision, baseUrl }],
      },
      modes: [true],
    },
    {
      name: "does not borrow static vision across the agent owner",
      facts: { agentId: "other", staticEntries: [vision] },
    },
    {
      name: "does not borrow static vision across the configured base URL",
      facts: {
        config: configuredProvider("https://custom.example.test/v1"),
        staticEntries: [{ ...vision, baseUrl }],
      },
    },
    {
      name: "does not borrow static vision across the visible API",
      facts: {
        entries: [textOnly(routeVision("openai-completions"))],
        staticEntries: [routeVision("openai-responses")],
      },
    },
    {
      name: "does not borrow static vision across the visible base URL",
      facts: {
        entries: [textOnly(routeVision("openai-responses", "https://custom.example.test/v1"))],
        staticEntries: [routeVision("openai-responses")],
      },
    },
    {
      name: "fails closed on providerless static image capabilities",
      facts: {
        staticEntries: [
          { ...vision, id: "shared-vision", provider: "first" },
          { ...vision, id: "shared-vision", provider: "second" },
        ],
      },
      model: "shared-vision",
      provider: null,
    },
    {
      name: "fails closed without a stale catalog when the prepared snapshot fails",
      facts: new Error("prepared catalog unavailable"),
      modes: [true],
    },
  ])(
    "$name",
    async ({
      facts,
      full,
      model = vision.id,
      provider = vision.provider,
      expected = false,
      modes = [true, false],
    }) => {
      const loadGatewayModelCatalog = vi.fn(async () => (facts instanceof Error ? [vision] : []));
      const loadGatewayModelCatalogSnapshot = vi.fn(async (params?: { readOnly?: boolean }) => {
        if (facts instanceof Error) {
          throw facts;
        }
        if (modes.length === 1 && params?.readOnly !== true) {
          throw new Error("full catalog discovery must not restart");
        }
        return snapshot(params?.readOnly ? facts : (full ?? facts));
      });
      await expect(
        resolveGatewayModelSupportsImages({
          agentId: "qa",
          model,
          provider: provider ?? undefined,
          loadGatewayModelCatalog,
          loadGatewayModelCatalogSnapshot,
        }),
      ).resolves.toBe(expected);
      expect(loadGatewayModelCatalogSnapshot.mock.calls.map(([params]) => params)).toEqual(
        modes.map((readOnly) => ({ agentId: "qa", readOnly })),
      );
      expect(loadGatewayModelCatalog).not.toHaveBeenCalled();
    },
  );

  test.each([
    [
      "deployment-gpt5",
      "microsoft-foundry",
      catalogModel("microsoft-foundry", "deployment-gpt5", { name: "gpt-5.4", input: ["text"] }),
    ],
    [
      "claude-sonnet-4-6",
      "claude-cli",
      catalogModel("claude-cli", "claude-sonnet-4-6", {
        name: "Claude Sonnet 4.6",
        input: ["text"],
      }),
    ],
    [
      "Qwen/Qwen3.5-35B-A3B",
      undefined,
      catalogModel("modelscope", "qwen/qwen3.5-35b-a3b", {
        name: "Qwen3.5 35B",
        input: ["text", "image"],
      }),
    ],
  ] as const)("resolves legacy or providerless vision for %s", async (model, provider, entry) => {
    await expect(
      resolveGatewayModelSupportsImages({
        model,
        provider,
        loadGatewayModelCatalog: async () => [entry],
      }),
    ).resolves.toBe(true);
  });
});
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
