import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { upsertAuthProfileWithLockOrThrow } from "../agents/auth-profiles/profiles.js";
import { resolveConfiguredModelPolicyAllow } from "../agents/model-selection-shared.js";
import { readConfigFileSnapshot } from "../config/io.js";
import * as fetchGuard from "../infra/net/fetch-guard.js";
import { SsrFBlockedError } from "../infra/net/ssrf.js";
import { closeOpenClawAgentDatabasesAsync } from "../state/openclaw-agent-db.js";
import { closeOpenClawStateDatabaseAsync } from "../state/openclaw-state-db.js";
import {
  refreshPickerCatalog,
  refreshWorkspaceModels,
  refreshConfiguredVision,
} from "./workspace-model-catalog.js";
import { workspaceModelIds } from "./workspace-model-selection.js";

async function withCatalog(run: (file: string) => Promise<void>) {
  const state = await mkdtemp(path.join(os.tmpdir(), "pep-catalog-"));
  const file = path.join(state, "openclaw.json");
  try {
    vi.stubEnv("OPENCLAW_STATE_DIR", state);
    vi.stubEnv("OPENCLAW_CONFIG_PATH", file);
    vi.stubEnv("OPENCLAW_AGENT_DIR", undefined);
    vi.stubEnv("OPENCLAW_OAUTH_DIR", undefined);
    await run(file);
  } finally {
    await closeOpenClawAgentDatabasesAsync();
    await closeOpenClawStateDatabaseAsync();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(state, { recursive: true, force: true });
  }
}

it("allows Fake-IP DNS only for the AskPepio catalog and rejects mixed private answers before sending the key", async () => {
  await withCatalog(async (file) => {
    const endpoint = "https://snapshot-alpha.sending.me/v1";
    const fetchModels = vi.fn(async () => Response.json({ data: [{ id: "new" }] }));
    vi.stubGlobal("fetch", fetchModels);
    const guardedFetch = fetchGuard.fetchWithSsrFGuard;
    const fakeV4 = { address: "198.18.0.21", family: 4 };
    const fakeV6 = { address: "fd00::21", family: 6 };
    let answers = [fakeV4];
    // A mocked fetch normally skips DNS. Inject only the answers into the real pinned lookup.
    const guard = vi
      .spyOn(fetchGuard, "fetchWithSsrFGuard")
      .mockImplementation((params) => guardedFetch({ ...params, lookupFn: async () => answers }));
    onTestFinished(() => {
      guard.mockRestore();
    });
    await upsertAuthProfileWithLockOrThrow({
      profileId: "vllm:manual",
      credential: { type: "api_key", provider: "vllm", key: "fixture-current" },
    });
    const refresh = async (baseUrl: string) => {
      await writeFile(
        file,
        JSON.stringify({
          auth: { profiles: { "vllm:manual": { provider: "vllm", mode: "api_key" } } },
          models: { providers: { vllm: { baseUrl, apiKey: "vllm:manual", models: [] } } },
        }),
      );
      return refreshWorkspaceModels(baseUrl, () => true);
    };
    for (const other of [
      "https://snapshot-alpha.sending.me.example.org/v1",
      "https://snapshot-alpha.sending.me:8443/v1",
      "https://snapshot-alpha.sending.me/other/v1",
    ]) {
      await expect(refresh(other)).rejects.toBeInstanceOf(SsrFBlockedError);
    }
    answers = [fakeV6];
    await expect(refresh("https://models.example.org/v1")).rejects.toBeInstanceOf(SsrFBlockedError);
    for (const address of ["10.0.0.1", "127.0.0.1", "169.254.169.254"]) {
      answers = [fakeV4, { address, family: 4 }];
      await expect(refresh(endpoint)).rejects.toBeInstanceOf(SsrFBlockedError);
    }
    expect(fetchModels).not.toHaveBeenCalled();
    answers = [fakeV4, fakeV6];
    await expect(refresh(endpoint)).resolves.toBe(true);
    expect(fetchModels).toHaveBeenCalledTimes(2);
    expect((await readConfigFileSnapshot()).sourceConfig.agents?.defaults?.models).toEqual({
      "vllm/new": {},
    });
  });
});

it("publishes only the signed-in key's choices, retaining aliases, other providers and valid defaults", async () => {
  await withCatalog(async (file) => {
    const endpoint = "https://models.example.invalid/v1";
    const read = () => readFile(file, "utf8");
    let active = true;
    const refresh = () => refreshWorkspaceModels(endpoint + "/", () => active);
    const fetchModels = vi.fn(async (url: URL | string, options: RequestInit) => {
      if (String(url) === "https://models.example.invalid/model_group/info") {
        return Response.json({
          data: [
            { model_group: "openai/new", supports_vision: true },
            { model_group: "old", supports_vision: true },
            { model_group: "unlisted", supports_vision: true },
          ],
        });
      }
      expect(String(url)).toBe(endpoint + "/models");
      expect(options.method).toBe("GET");
      expect(options.redirect).toBe("manual");
      expect(new Headers(options.headers).get("authorization")).toBe("Bearer fixture-current");
      return Response.json({
        data: [
          { id: "openai/new", max_input_tokens: 120000, max_output_tokens: 8000 },
          { id: "old" },
          { id: "openai/new" },
        ],
      });
    });
    vi.stubGlobal("fetch", fetchModels);
    await writeFile(
      file,
      JSON.stringify({
        agents: {
          defaults: {
            model: { primary: "vllm/old" },
            models: { "other/local": {}, "vllm/old": { alias: "Old" }, "vllm/removed": {} },
          },
        },
        auth: { profiles: { "vllm:manual": { provider: "vllm", mode: "api_key" } } },
        models: {
          providers: {
            vllm: {
              api: "openai-completions",
              baseUrl: endpoint,
              apiKey: "vllm:manual",
              models: [
                { id: "old", name: "Original", contextWindow: 64000, maxTokens: 8192 },
                { id: "removed", name: "Removed" },
              ],
            },
          },
        },
      }),
    );
    await expect(refresh()).rejects.toThrow();
    await upsertAuthProfileWithLockOrThrow({
      profileId: "vllm:manual",
      credential: { type: "api_key", provider: "vllm", key: "fixture-current" },
    });
    await refreshWorkspaceModels("https://different.invalid/v1", () => true);
    expect(fetchModels).not.toHaveBeenCalled();
    await refresh();
    const updated = await read();
    expect(updated).not.toContain("fixture-current");
    const snapshot = await readConfigFileSnapshot();
    expect(snapshot.valid).toBe(true);
    expect(resolveConfiguredModelPolicyAllow({ cfg: snapshot.sourceConfig }).refs).toEqual([
      "other/local",
      "vllm/openai/new",
      "vllm/old",
    ]);
    expect(snapshot.sourceConfig.agents?.defaults?.models).toEqual({
      "other/local": {},
      "vllm/openai/new": {},
      "vllm/old": { alias: "Old" },
    });
    expect(snapshot.sourceConfig.agents?.defaults?.model).toEqual({ primary: "vllm/old" });
    expect(snapshot.sourceConfig.models?.providers?.vllm?.models).toMatchObject([
      {
        id: "openai/new",
        input: ["text", "image"],
        contextWindow: 120000,
        maxTokens: 8000,
        params: { supportsPiiReplace: true },
      },
      { id: "old", name: "Original", input: ["text", "image"], contextWindow: 64000 },
    ]);
    await refresh();
    expect(fetchModels).toHaveBeenCalledTimes(4);
    expect(await read()).toBe(updated);
    for (const data of [
      { data: null },
      { data: [{ id: "*" }] },
      { data: [{ id: "bad" }, {}] },
      { models: ["bad"] },
    ]) {
      fetchModels.mockResolvedValueOnce(Response.json(data));
      await expect(refresh()).rejects.toThrow();
      expect(await read()).toBe(updated);
    }
    for (const status of [302, 401, 403, 503]) {
      fetchModels.mockResolvedValueOnce(new Response(null, { status }));
      await expect(refresh()).rejects.toThrow();
      expect(await read()).toBe(updated);
    }
    fetchModels.mockImplementationOnce(async () => {
      active = false;
      return Response.json({ data: [{ id: "late" }] });
    });
    await refresh();
    expect(await read()).toBe(updated);
    active = true;
    fetchModels.mockResolvedValueOnce(Response.json({ data: [{ id: "openai/new" }] }));
    await refresh();
    const refreshed = (await readConfigFileSnapshot()).sourceConfig;
    expect(refreshed.agents?.defaults?.model).toEqual({ primary: "vllm/openai/new" });
    expect(resolveConfiguredModelPolicyAllow({ cfg: refreshed }).refs).toEqual([
      "other/local",
      "vllm/openai/new",
    ]);
    fetchModels.mockResolvedValueOnce(Response.json({ data: [] }));
    expect(await refreshPickerCatalog(endpoint, () => true)).toEqual({ changed: true });
    const empty = (await readConfigFileSnapshot()).sourceConfig;
    expect(empty.models?.providers?.vllm?.models).toEqual([]);
    expect(empty.agents?.defaults?.model).not.toHaveProperty("primary");
    expect(empty.agents?.defaults?.models).toEqual({ "other/local": {} });
    expect(workspaceModelIds(empty, "vllm")).toEqual(new Set());
    fetchModels.mockResolvedValueOnce(Response.json({ data: [] }));
    expect(await refreshPickerCatalog(endpoint, () => true)).toEqual({ changed: false });
    await refresh();
    const restored = (await readConfigFileSnapshot()).sourceConfig;
    expect(restored.agents?.defaults?.model).toEqual({ primary: "vllm/openai/new" });
    expect(workspaceModelIds(restored, "vllm")?.has("openai/new")).toBe(true);
    expect(resolveConfiguredModelPolicyAllow({ cfg: restored }).refs).toContain("vllm/openai/new");
    const managed = JSON.parse(await read());
    const policy = { allow: ["other/local", "vllm/openai/new"] };
    managed.agents.defaults.modelPolicy = policy;
    await writeFile(file, JSON.stringify(managed));
    await refresh();
    expect((await readConfigFileSnapshot()).sourceConfig.agents?.defaults?.modelPolicy).toEqual(
      policy,
    );
  });
});

it("resolves image inputs from the callable list even when the group route is denied", async () => {
  await withCatalog(async (file) => {
    const baseUrl = "https://models.example.invalid/v1";
    await writeFile(
      file,
      JSON.stringify({
        auth: { profiles: { "vllm:manual": { provider: "vllm", mode: "api_key" } } },
        models: { providers: { vllm: { baseUrl, apiKey: "vllm:manual", models: [] } } },
      }),
    );
    await upsertAuthProfileWithLockOrThrow({
      profileId: "vllm:manual",
      credential: { type: "api_key", provider: "vllm", key: "fixture" },
    });
    const image = { supported_modalities: ["text", "image"] };
    const data: Record<string, unknown>[] = [
      { id: "direct", ...image },
      { id: "nested", model_info: image },
      { id: "disabled", supports_vision: false, model_info: { supports_vision: true }, ...image },
      { id: "nested-disabled", model_info: { supports_vision: false }, ...image },
      { id: "text", supported_modalities: ["text"], model_info: image },
      { id: "invalid-flag", supports_vision: "false", model_info: { supports_vision: true } },
    ];
    const fetchModels = vi.fn(async (url: URL | string) =>
      String(url) === baseUrl + "/models"
        ? Response.json({ data })
        : new Response(null, { status: 403 }),
    );
    vi.stubGlobal("fetch", fetchModels);
    const refresh = () => refreshWorkspaceModels(baseUrl, () => true);
    await refresh();
    expect(fetchModels).toHaveBeenCalledTimes(1);
    data.push(
      { id: "output", supported_output_modalities: ["image"], supports_pdf_input: true },
      { id: "malformed", supported_modalities: ["image", null] },
    );
    await refresh();
    expect(fetchModels).toHaveBeenCalledTimes(3);
    expect(String(fetchModels.mock.calls[2][0])).toBe(
      "https://models.example.invalid/model_group/info",
    );
    const models = (await readConfigFileSnapshot()).sourceConfig.models?.providers?.vllm.models;
    expect(models?.map(({ id, input }) => [id, input])).toEqual([
      ["direct", ["text", "image"]],
      ["nested", ["text", "image"]],
      ["disabled", ["text"]],
      ["nested-disabled", ["text"]],
      ["text", ["text"]],
      ["invalid-flag", ["text", "image"]],
      ["output", ["text"]],
      ["malformed", ["text"]],
    ]);
  });
});

it("updates vision only on eligible configured routes without importing other key-visible models", async () => {
  await withCatalog(async (file) => {
    const cfg = {
      auth: { profiles: { "custom:manual": { provider: "custom", mode: "api_key" } } },
      models: {
        providers: {
          custom: {
            api: "openai-completions",
            baseUrl: "http://127.0.0.1:4000/v1",
            apiKey: "custom:manual",
            models: [
              { id: "vision", name: "custom name", params: { supportsPiiReplace: true } },
              { id: "other", name: "other", input: ["text"] },
              {
                id: "alternate",
                name: "alternate",
                baseUrl: "https://different.invalid",
                params: { supportsPiiReplace: true },
              },
            ],
          },
        },
      },
    };
    await writeFile(file, JSON.stringify(cfg));
    await upsertAuthProfileWithLockOrThrow({
      profileId: "custom:manual",
      credential: { type: "api_key", provider: "custom", key: "fixture" },
    });
    let vision = true;
    const fetchModels = vi.fn(async (url: URL | string, options: RequestInit) => {
      expect(new Headers(options.headers).get("authorization")).toBe("Bearer fixture");
      if (String(url) === "http://127.0.0.1:4000/v1/models") {
        return Response.json({ data: [{ id: "vision" }, { id: "other" }, { id: "extra" }] });
      }
      expect(String(url)).toBe("http://127.0.0.1:4000/model_group/info");
      return Response.json({
        data: [
          { model_group: "vision", supports_vision: vision },
          { model_group: "other", supports_vision: true },
        ],
      });
    });
    vi.stubGlobal("fetch", fetchModels);
    const read = async () =>
      (await readConfigFileSnapshot()).sourceConfig.models?.providers?.custom.models;
    expect(await refreshConfiguredVision(undefined, () => true)).toBe(true);
    const models = await read();
    expect(models?.map((row) => row.id)).toEqual(["vision", "other", "alternate"]);
    expect(models?.[0].input).toEqual(["text", "image"]);
    expect(models?.[1].input).toEqual(["text"]);
    expect(models?.[2].input).toBeUndefined();
    vision = false;
    expect(await refreshConfiguredVision(undefined, () => true)).toBe(true);
    expect((await read())?.[0].input).toEqual(["text"]);
    expect(fetchModels).toHaveBeenCalledTimes(4);
  });
});
