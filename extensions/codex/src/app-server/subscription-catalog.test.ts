import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { createModelFixture } from "./model-fixture.test-support.js";
import type { CodexAppServerClientOptions } from "./shared-client.js";
import { acquireSubscriptionClient } from "./subscription-catalog.js";
import { createClientHarness } from "./test-support.js";

const fetchRows = vi.hoisted(() => vi.fn());
vi.mock("openclaw/plugin-sdk/provider-catalog-live-runtime", () => ({
  fetchLiveProviderModelRows: fetchRows,
  LiveModelCatalogHttpError: class extends Error {
    status = 403;
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  fetchRows.mockReset();
});
function fixture(slug: string) {
  const { client } = createClientHarness({
    onWrite(line, send) {
      const { id, method } = JSON.parse(line);
      if (method === "config/read") {
        send({ id, result: { config: {}, origins: {} } });
        return;
      }
      expect(method).toBe("model/list");
      send({ id, result: { data: [createModelFixture(slug)], nextCursor: null } });
    },
  });
  vi.spyOn(client, "getServerVersion").mockReturnValue("0.169.0");
  return client;
}
function options(id: string): CodexAppServerClientOptions {
  return {
    agentDir: "/tmp/fixture",
    startOptions: {
      command: "codex",
      commandSource: "managed",
      transport: "stdio",
      args: ["app-server"],
      headers: {},
      homeScope: "agent",
    },
    preparedAuth: {
      kind: "profile",
      profileId: id,
      store: { version: 1, profiles: {} },
      snapshot: {
        secretFreeCacheKey: id,
        loginParams: {
          type: "chatgptAuthTokens",
          accessToken: "test-" + id,
          chatgptAccountId: id,
          chatgptPlanType: "plus",
        },
      },
    },
  };
}

it("uses a verified account catalog before starting a missing model and keeps ordinary turns native", async () => {
  const original = fixture("ordinary"),
    refreshed = fixture("future");
  const release = vi.fn();
  const acquire = vi.fn(async (opts?: CodexAppServerClientOptions) => {
    const arg = opts?.startOptions?.args.find((a) => a.startsWith("model_catalog_json="));
    if (!arg) {
      return original;
    }
    const file = JSON.parse(arg.split("=")[1]!);
    const body = JSON.parse(await readFile(file, "utf8"));
    expect(body.models[0].context_window).toBe(720000);
    return refreshed;
  });
  fetchRows.mockResolvedValue([{ slug: "future", context_window: 720000 }]);
  const run = (model: string, id = "a") =>
    acquireSubscriptionClient(original, options(id), model, acquire, release);
  try {
    expect(await run("ordinary")).toBe(original);
    expect(fetchRows).not.toHaveBeenCalled();
    expect(await run("future")).toBe(refreshed);
    expect(release).toHaveBeenCalledWith(original);
    expect(await run("future")).toBe(refreshed);
    expect(fetchRows).toHaveBeenCalledTimes(1);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000);
    fetchRows.mockRejectedValue(new Error("offline"));
    expect(await run("future")).toBe(refreshed);
    clock.mockRestore();
    expect(await run("future", "b")).toBe(original);
    expect(fetchRows).toHaveBeenCalledTimes(3);
    const { LiveModelCatalogHttpError } =
      await import("openclaw/plugin-sdk/provider-catalog-live-runtime");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 302_000);
    fetchRows.mockRejectedValue(new LiveModelCatalogHttpError("openai", 403));
    expect(await run("future")).toBe(original);
    fetchRows.mockRejectedValue(new Error("offline"));
    expect(await run("future")).toBe(original);
    expect(fetchRows).toHaveBeenCalledTimes(5);
  } finally {
    original.close();
    refreshed.close();
  }
});

it("leaves a pinned operator catalog alone and discards a late response after account change", async () => {
  const original = fixture("old");
  const acquire = vi.fn(async () => original);
  const release = vi.fn();
  const opts = options("agent");
  try {
    const pinned = options("agent");
    pinned.startOptions?.args.push("-c", 'model_catalog_json="/custom.json"');
    expect(await acquireSubscriptionClient(original, pinned, "new", acquire, release)).toBe(
      original,
    );
    expect(fetchRows).not.toHaveBeenCalled();
    fetchRows.mockImplementationOnce(async () => {
      vi.spyOn(original, "getModelCatalogRevision").mockReturnValue(99);
      return [{ slug: "new" }];
    });
    await expect(
      acquireSubscriptionClient(original, opts, "new", acquire, release),
    ).rejects.toThrow("owner changed");
    expect(release).toHaveBeenCalledExactlyOnceWith(original);
    expect(acquire).not.toHaveBeenCalled();
  } finally {
    original.close();
  }
});

it("coalesces simultaneous metadata repairs into a single native launch configuration", async () => {
  const original = fixture("old"),
    replacement = fixture("next");
  const release = vi.fn();
  const paths = new Set<string>();
  const acquire = vi.fn(async (opts?: CodexAppServerClientOptions) => {
    paths.add(JSON.stringify(opts?.startOptions?.args));
    return replacement;
  });
  fetchRows.mockImplementation(async () => {
    await delay(20);
    return [{ slug: "next" }];
  });
  try {
    const run = () => acquireSubscriptionClient(original, options("a"), "next", acquire, release);
    const clients = await Promise.all([run(), run()]);
    expect(clients.every((client) => client === replacement)).toBe(true);
    expect(fetchRows).toHaveBeenCalledTimes(1);
    expect(paths.size).toBe(1);
    expect(release).toHaveBeenCalledTimes(2);
  } finally {
    original.close();
    replacement.close();
  }
});
