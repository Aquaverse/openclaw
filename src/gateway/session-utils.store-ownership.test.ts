import fs from "node:fs";
import "./session-utils-provider.test-support.js";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { resolveLegacyInheritedAuthAgentId } from "../agents/legacy-inherited-auth-dir.js";
import { resetConfigRuntimeState, setRuntimeConfigSnapshot } from "../config/config.js";
import type { OpenClawConfig } from "../config/config.js";
import { retainLegacyDefaultAgentId } from "../config/legacy.default-agent-owner.js";
import type { SessionEntry } from "../config/sessions.js";
import {
  listSessionChildEntriesReadOnly,
  listSessionEntriesReadOnly,
  replaceSessionEntry,
} from "../config/sessions/session-accessor.js";
import { resolveSqliteTargetFromSessionStorePath } from "../config/sessions/session-sqlite-target.js";
import { resolveIncognitoOpenClawAgentSqlitePath } from "../state/openclaw-agent-db.js";
import { loadSessionEntryAsync } from "./session-entry-load.test-support.js";
import { resolveSessionStoreAgentId, resolveSessionStoreKey } from "./session-store-key.js";
import { resolveGatewaySessionStoreTargetWithStoreAsync } from "./session-utils-store-lookup.js";
import {
  loadGatewaySessionEntryReadOnlyInWorker,
  resolveGatewaySessionStoreTargetInWorker,
} from "./session-utils-store-worker.js";
import { loadGatewaySessionEntryReadOnlyAsync } from "./session-utils-store.js";
import {
  agentStore,
  closeSessionSqliteDatabasesForTest,
  makeSession,
  seedDeletedMainStores,
  seedSessionEntries,
  storeConfig,
  withStateDirEnv,
} from "./session-utils.test-support.js";

const { resetSessionProviderArtifacts } = await import("./session-utils-provider.test-support.js");

async function withConfiguredStateDir(
  prefix: string,
  run: (ctx: { tempRoot: string; stateDir: string }) => Promise<void>,
) {
  resetConfigRuntimeState();
  try {
    await withStateDirEnv(prefix, run);
  } finally {
    resetConfigRuntimeState();
  }
}

test("resolves fixed-store and auth owners independently of retained Doctor ownership", () => {
  const cfg = retainLegacyDefaultAgentId(
    {
      agents: {
        ownership: "explicit",
        defaults: {
          systemAgent: { agentId: "ops" },
          sessionStore: { agentId: "   " },
        },
        entries: { ops: {}, research: {} },
      },
      session: { mainKey: "work", store: "/tmp/openclaw-fixed-sessions.json" },
    } satisfies OpenClawConfig,
    "ops",
  );
  expect(resolveSessionStoreKey({ cfg, sessionKey: "incident-42" })).toBe("agent:ops:incident-42");
  const explicit = { agents: { ownership: "explicit" as const, entries: { a: {}, b: {} } } };
  expect(() =>
    resolveSessionStoreKey({
      cfg: retainLegacyDefaultAgentId({ ...explicit }, "a"),
      sessionKey: "incident-42",
    }),
  ).toThrowError(expect.objectContaining({ code: "AGENT_SELECTION_REQUIRED" }));
  expect(
    resolveLegacyInheritedAuthAgentId({
      ...explicit,
      agents: { ...explicit.agents, defaults: { authInheritance: { agentId: "saved" } } },
    }),
  ).toBe("saved");
  expect(resolveLegacyInheritedAuthAgentId(explicit)).toBe("main");
  expect(resolveLegacyInheritedAuthAgentId(retainLegacyDefaultAgentId(explicit, "a"))).toBe("main");
  expect(resolveLegacyInheritedAuthAgentId({ agents: { entries: { solo: {} } } })).toBe("solo");
});

describe("gateway session store ownership", () => {
  beforeEach(resetSessionProviderArtifacts);

  afterAll(closeSessionSqliteDatabasesForTest);

  test.each(["ops", "retired"])(
    "resolves bare keys only for configured fixed-store owner %s",
    (owner) => {
      const cfg = {
        session: { mainKey: "main", store: "/tmp/shared.sqlite" },
        agents: {
          ownership: "explicit",
          defaults: { sessionStore: { agentId: owner } },
          entries: { ops: {}, research: {} },
        },
      } as OpenClawConfig;
      if (owner === "ops") {
        expect(resolveSessionStoreKey({ cfg, sessionKey: "main" })).toBe("agent:ops:main");
        expect(resolveSessionStoreKey({ cfg, sessionKey: "thread-1" })).toBe("agent:ops:thread-1");
        expect(resolveSessionStoreAgentId(cfg, "global")).toBe("ops");
      } else {
        expect(() => resolveSessionStoreKey({ cfg, sessionKey: "thread-1" })).toThrowError(
          expect.objectContaining({ code: "AGENT_SELECTION_REQUIRED" }),
        );
        expect(() => resolveSessionStoreAgentId(cfg, "global")).toThrowError(
          expect.objectContaining({ code: "AGENT_SELECTION_REQUIRED" }),
        );
      }
    },
  );

  test("resolveSessionStoreKey honors global scope", async () => {
    const cfg = {
      session: { scope: "global", mainKey: "work" },
      agents: { entries: { ops: {} } },
    } as OpenClawConfig;
    expect(resolveSessionStoreKey({ cfg, sessionKey: "main" })).toBe("global");
    const target = await resolveGatewaySessionStoreTargetInWorker({
      cfg,
      key: "main",
      projection: "list",
      exactRead: true,
      readOnly: false,
    });
    expect(target).toMatchObject({ canonicalKey: "global", agentId: "ops" });
  });

  test.each(["fixed", "discovered", "cross-root", "legacy"] as const)(
    "keeps %s store paths and contents paired without provisioning legacy stores",
    async (layout) => {
      await withStateDirEnv("session-utils-store-layout-", async ({ stateDir, tempRoot }) => {
        const fixed = layout === "fixed";
        const agentId = fixed ? "ops" : layout === "cross-root" ? "old" : "retired-agent";
        const key = `agent:${agentId}:main`;
        const template =
          layout === "cross-root"
            ? path.join(
                tempRoot,
                "stores",
                "{agentId}",
                "agents",
                "{agentId}",
                "sessions",
                "sessions.json",
              )
            : agentStore(stateDir);
        const storePath = fixed
          ? path.join(stateDir, "configured", "sessions.json")
          : layout === "cross-root"
            ? template.replace("{agentId}", "work").replace("{agentId}", "old")
            : agentStore(stateDir, layout === "discovered" ? "Retired Agent" : agentId);
        const cfg = storeConfig(
          fixed ? storePath : template,
          fixed ? { ops: {} } : layout === "cross-root" ? { ops: {}, work: {} } : { main: {} },
        );
        const otherKey = `agent:${agentId}:other`;
        const records = { [layout === "discovered" ? otherKey : key]: makeSession("selected") };
        if (layout === "legacy") {
          fs.mkdirSync(path.dirname(storePath), { recursive: true });
          fs.writeFileSync(storePath, JSON.stringify(records), "utf8");
        } else {
          seedSessionEntries(storePath, records);
        }
        if (fixed) {
          seedSessionEntries(agentStore(stateDir, agentId), {
            [key]: makeSession("stale", { updatedAt: 99 }),
          });
        }
        const target = await resolveGatewaySessionStoreTargetWithStoreAsync({
          cfg,
          key,
          ...(layout === "discovered"
            ? { store: { [key]: makeSession("fallback", { updatedAt: 99 }) } }
            : {}),
        });
        expect(target.storePath).toBe(path.resolve(storePath));
        if (layout === "legacy") {
          expect(target.store).toEqual({});
          const sqlitePath = resolveSqliteTargetFromSessionStorePath(storePath, { agentId }).path;
          expect(sqlitePath).toBeDefined();
          expect(fs.existsSync(sqlitePath!)).toBe(false);
          expect(fs.readdirSync(path.dirname(storePath))).toEqual(["sessions.json"]);
        } else if (layout === "discovered") {
          expect(target.store[otherKey]?.sessionId).toBe("selected");
          expect(target.store).not.toHaveProperty(key);
        } else {
          expect(target.store[key]?.sessionId).toBe("selected");
        }
      });
    },
  );
  test("session targets preserve explicit sentinel owners and reject discovered collisions", async () => {
    await withStateDirEnv("session-utils-batch-owners-", async ({ stateDir }) => {
      const cfg = {
        session: { store: agentStore(stateDir) },
        agents: { ownership: "explicit", entries: { ops: {}, research: {} } },
      } satisfies OpenClawConfig;
      for (const agentId of ["ops", "research"]) {
        await replaceSessionEntry(
          {
            agentId,
            sessionKey: "global",
            storePath: cfg.session.store.replaceAll("{agentId}", agentId),
          },
          makeSession(`global-${agentId}`),
        );
      }
      expect(
        await Promise.all(
          ["research", "ops"].map(
            async (agentId) =>
              await resolveGatewaySessionStoreTargetWithStoreAsync({
                cfg,
                key: "global",
                agentId,
                projection: "list",
                readOnly: true,
                exactRead: true,
              }),
          ),
        ),
      ).toMatchObject([
        { agentId: "research", store: { global: { sessionId: "global-research" } } },
        { agentId: "ops", store: { global: { sessionId: "global-ops" } } },
      ]);
      for (const directory of ["Retired Agent", "retired-agent"]) {
        seedSessionEntries(path.join(stateDir, "agents", directory, "sessions", "sessions.json"), {
          "agent:retired-agent:main": { sessionId: directory, updatedAt: 1 },
        });
      }
      const key = "agent:retired-agent:main";
      await expect(
        resolveGatewaySessionStoreTargetWithStoreAsync({
          cfg,
          key,
          readOnly: true,
          exactRead: true,
        }),
      ).rejects.toThrow("openclaw doctor --fix");
    });
  });

  test("loadGatewaySessionEntryReadOnly does not materialize a missing configured agent", async () => {
    await withConfiguredStateDir("session-utils-load-entry-read-only-", async ({ stateDir }) => {
      const cfg = storeConfig(agentStore(stateDir), { main: {}, missing: {} });
      setRuntimeConfigSnapshot(cfg, cfg);

      const loaded = await loadGatewaySessionEntryReadOnlyAsync("agent:missing:main");

      expect(loaded.entry).toBeUndefined();
      expect(fs.existsSync(path.join(stateDir, "agents", "missing"))).toBe(false);
    });
  });

  test("worker history reads only the selected row and direct children", async () => {
    await withConfiguredStateDir("session-utils-exact-read-only-", async ({ stateDir }) => {
      const storePath = agentStore(stateDir, "main");
      const cfg = storeConfig(storePath);
      const parentKey = "agent:main:main";
      const childKey = "agent:main:child";
      const now = Date.now();
      seedSessionEntries(storePath, {
        [parentKey]: { sessionId: "parent", updatedAt: now },
        [childKey]: { sessionId: "child", spawnedBy: parentKey, updatedAt: now + 1 },
        ...Object.fromEntries(
          Array.from({ length: 40 }, (_, index) => [
            `agent:main:unrelated-${index}`,
            { sessionId: `unrelated-${index}`, updatedAt: now + index + 2 },
          ]),
        ),
      });
      setRuntimeConfigSnapshot(cfg, cfg);
      expect(
        listSessionEntriesReadOnly({ agentId: "main", storePath }).map((item) => item.sessionKey),
      ).toContain(childKey);
      expect(
        (await loadGatewaySessionEntryReadOnlyAsync(childKey, { clone: false })).entry,
      ).toMatchObject({
        sessionId: "child",
        spawnedBy: parentKey,
      });
      expect(
        (
          await listSessionChildEntriesReadOnly({
            agentId: "main",
            clone: false,
            sessionKey: parentKey,
            storePath,
          })
        ).map((item) => item.sessionKey),
      ).toEqual([childKey]);
      const loaded = await loadGatewaySessionEntryReadOnlyInWorker({
        cfg,
        key: "main",
        includeStoreChildEntries: true,
      });

      expect(loaded.entry?.sessionId).toBe("parent");
      expect(Object.keys(loaded.store).toSorted()).toEqual([childKey, parentKey]);
    });
  });

  test("keeps private deleted-main discovery ahead of replacement selection", async () => {
    await withConfiguredStateDir("session-utils-load-deleted-main-entry-", async ({ stateDir }) => {
      const { storeTemplate, deletedStorePath } = seedDeletedMainStores(stateDir);
      const cfg = {
        session: { store: storeTemplate },
        agents: { ownership: "explicit", entries: { ops: {}, research: {} } },
      } as OpenClawConfig;
      setRuntimeConfigSnapshot(cfg, cfg);

      const loaded = await loadSessionEntryAsync("agent:main:main", { agentId: "research" });
      expect(loaded.canonicalKey).toBe("agent:main:main");
      expect(loaded.storePath).toBe(path.resolve(deletedStorePath));
      expect(loaded.entry?.sessionId).toBe("sess-deleted-main");
    });
  });

  test.each([false, true])(
    "keeps deleted-main incognito lookups in their process store (exactRead=%s)",
    async (exactRead) => {
      await withStateDirEnv("session-utils-deleted-main-incognito-", async ({ stateDir }) => {
        const storePath = agentStore(stateDir, "main");
        fs.mkdirSync(path.dirname(storePath), { recursive: true });
        const key = "agent:main:dashboard:incognito-retired-owner";
        seedSessionEntries(storePath, {
          "agent:main:main": makeSession("durable-main"),
        });
        await replaceSessionEntry(
          { agentId: "main", sessionKey: key, storePath },
          { sessionId: "incognito-owner", updatedAt: 1, incognito: true },
        );
        const cfg: OpenClawConfig = {
          session: { store: agentStore(stateDir) },
          agents: { entries: { ops: {} } },
        };
        for (const requestedKey of [key, "agent:main:dashboard:incognito-missing"]) {
          const target = await resolveGatewaySessionStoreTargetWithStoreAsync({
            cfg,
            key: requestedKey,
            readOnly: true,
            exactRead,
          });
          expect(target.storePath).toBe(
            resolveIncognitoOpenClawAgentSqlitePath({ agentId: "main" }),
          );
          expect(target.storeKeys).toEqual([requestedKey]);
          expect(target.store[requestedKey]?.sessionId).toBe(
            requestedKey === key ? "incognito-owner" : undefined,
          );
          expect(target.store["agent:main:main"]).toBeUndefined();
        }
      });
    },
  );

  test("loadSessionEntry rejects deleted main aliases when mainKey is customized", async () => {
    await withConfiguredStateDir("session-utils-load-deleted-main-alias-", async ({ stateDir }) => {
      const { storeTemplate } = seedDeletedMainStores(stateDir, "work");
      const cfg: OpenClawConfig = {
        session: { mainKey: "work", store: storeTemplate },
        agents: { entries: { ops: {} } },
      };
      setRuntimeConfigSnapshot(cfg, cfg);

      await expect(loadSessionEntryAsync("agent:main:work")).rejects.toThrow(
        "openclaw doctor --fix",
      );
    });
  });

  test("session store target preparation rejects legacy aliases", async () => {
    const cfg = {
      session: { mainKey: "work" },
      agents: { entries: { ops: {} } },
    } as OpenClawConfig;
    const store: Record<string, SessionEntry> = {
      "agent:ops:work": makeSession("sess-stale"),
      "agent:ops:main": makeSession("sess-fresh", { updatedAt: 2 }),
    };

    await expect(
      resolveGatewaySessionStoreTargetWithStoreAsync({
        cfg,
        key: "agent:ops:main",
        store,
      }),
    ).rejects.toThrow("openclaw doctor --fix");
  });
});
