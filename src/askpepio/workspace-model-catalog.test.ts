import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { upsertAuthProfileWithLockOrThrow } from "../agents/auth-profiles/profiles.js";
import { readConfigFileSnapshot } from "../config/io.js";
import { closeOpenClawAgentDatabasesAsync } from "../state/openclaw-agent-db.js";
import { closeOpenClawStateDatabaseAsync } from "../state/openclaw-state-db.js";
import { refreshWorkspaceModels } from "./workspace-model-catalog.js";

it("publishes only the signed-in key's choices, retaining aliases, other providers and valid defaults", async () => {
  const state = await mkdtemp(path.join(os.tmpdir(), "pep-catalog-"));
  const file = path.join(state, "openclaw.json");
  const endpoint = "https://models.example.invalid/v1";
  const read = () => readFile(file, "utf8");
  let active = true;
  const refresh = () => refreshWorkspaceModels(endpoint + "/", () => active);
  const fetchModels = vi.fn(async (url: URL | string, options: RequestInit) => {
    expect(String(url)).toBe(endpoint + "/models");
    expect(options.method).toBe("GET");
    expect(options.redirect).toBe("manual");
    expect(new Headers(options.headers).get("authorization")).toBe("Bearer fixture-current");
    return Response.json({
      data: [
        { id: "new", max_input_tokens: 120000, max_output_tokens: 8000 },
        { id: "old" },
        { id: "new" },
      ],
    });
  });
  try {
    vi.stubGlobal("fetch", fetchModels);
    vi.stubEnv("OPENCLAW_STATE_DIR", state);
    vi.stubEnv("OPENCLAW_CONFIG_PATH", file);
    vi.stubEnv("OPENCLAW_AGENT_DIR", undefined);
    vi.stubEnv("OPENCLAW_OAUTH_DIR", undefined);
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
    expect(snapshot.sourceConfig.agents?.defaults?.models).toEqual({
      "other/local": {},
      "vllm/new": {},
      "vllm/old": { alias: "Old" },
    });
    expect(snapshot.sourceConfig.agents?.defaults?.model).toEqual({ primary: "vllm/old" });
    expect(snapshot.sourceConfig.models?.providers?.vllm?.models).toMatchObject([
      { id: "new", contextWindow: 120000, maxTokens: 8000, params: { supportsPiiReplace: true } },
      { id: "old", name: "Original", contextWindow: 64000 },
    ]);
    await refresh();
    expect(fetchModels).toHaveBeenCalledTimes(2);
    expect(await read()).toBe(updated);
    for (const data of [{ data: [] }, { data: [{ id: "bad" }, {}] }, { models: ["bad"] }]) {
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
    fetchModels.mockResolvedValueOnce(Response.json({ data: [{ id: "new" }] }));
    await refresh();
    expect((await readConfigFileSnapshot()).sourceConfig.agents?.defaults?.model).toEqual({
      primary: "vllm/new",
    });
  } finally {
    await closeOpenClawAgentDatabasesAsync();
    await closeOpenClawStateDatabaseAsync();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(state, { recursive: true, force: true });
  }
});
