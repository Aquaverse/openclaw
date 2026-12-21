import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { readConfigFileSnapshot } from "../config/io.js";
import { refreshWorkspaceModels } from "./workspace-model-catalog.js";

it("publishes only the signed-in key's choices, retaining aliases, other providers and valid defaults", async () => {
  const state = await mkdtemp(path.join(os.tmpdir(), "pep-catalog-"));
  const file = path.join(state, "openclaw.json");
  const endpoint = "https://models.example.invalid/v1";
  const read = () => readFile(file, "utf8");
  let active = true;
  const session = {
    accounts: "https://accounts.example.invalid",
    owner: {
      id: "owner",
      service: "https://accounts.example.invalid",
      modelsProof: "b".repeat(64),
    },
  };
  const refresh = () => refreshWorkspaceModels(endpoint + "/", () => active, session);
  const fetchModels = vi.fn(async (url: URL, options: RequestInit) => {
    expect(url.href).toBe(session.accounts + "/v1/gateway/models");
    expect(options.method).toBe("POST");
    expect(options.redirect).toBe("error");
    expect(new Headers(options.headers).get("authorization")).toBe(
      "Models owner:" + "b".repeat(64),
    );
    return Response.json({
      ap_user_id: "owner",
      models: ["new", "old", "new"],
      model_configurations: { new: { max_input_tokens: 120000, max_output_tokens: 8000 } },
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
    await refreshWorkspaceModels("https://different.invalid/v1", () => true, session);
    expect(fetchModels).not.toHaveBeenCalled();
    await refresh();
    const updated = await read();
    expect(updated).not.toContain(session.owner.modelsProof);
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
    for (const data of [
      { ap_user_id: "owner", models: [] },
      { ap_user_id: "owner", models: ["bad", {}] },
      { ap_user_id: "other", models: ["bad"] },
    ]) {
      fetchModels.mockResolvedValueOnce(Response.json(data));
      await expect(refresh()).rejects.toThrow();
      expect(await read()).toBe(updated);
    }
    fetchModels.mockImplementationOnce(async () => {
      active = false;
      return Response.json({ ap_user_id: "owner", models: ["late"] });
    });
    await refresh();
    expect(await read()).toBe(updated);
    active = true;
    fetchModels.mockResolvedValueOnce(Response.json({ ap_user_id: "owner", models: ["new"] }));
    await refresh();
    expect((await readConfigFileSnapshot()).sourceConfig.agents?.defaults?.model).toEqual({
      primary: "vllm/new",
    });
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(state, { recursive: true, force: true });
  }
});
