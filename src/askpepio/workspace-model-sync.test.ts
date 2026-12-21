import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { upsertAuthProfileWithLockOrThrow } from "../agents/auth-profiles/profiles.js";
import { readConfigFileSnapshot } from "../config/io.js";
import { closeOpenClawAgentDatabasesAsync } from "../state/openclaw-agent-db.js";
import { closeOpenClawStateDatabaseAsync } from "../state/openclaw-state-db.js";
import { syncWorkspaceModelWindow, type WorkspaceModelRefresh } from "./workspace-model-sync.js";

const login = vi.hoisted(() => ({ active: true, owner: "" }));
vi.mock("./browser-login.js", () => ({
  workspaceCatalogSession: () => ({
    accounts: "https://accounts.example.test",
    owner: {
      id: login.owner,
      service: "https://accounts.example.test",
      modelsProof: login.owner.repeat(64),
    },
  }),
  captureWorkspaceLogin: () => () => login.active,
  activeWorkspaceModelEndpoint: () => "https://models.example.invalid/v1",
}));

it("resumes each workspace with its scoped catalog proof and restores the reported window after an offline startup", async () => {
  const states = await Promise.all(
    ["one", "two"].map((id) => mkdtemp(path.join(os.tmpdir(), "askpepio-model-" + id))),
  );
  let online = true;
  const fetchModel = vi.fn(async (_url: URL, options: RequestInit) => {
    expect(_url.href).toBe("https://accounts.example.test/v1/gateway/models");
    expect(new Headers(options.headers).get("authorization")).toBe(
      "Models " + login.owner + ":" + login.owner.repeat(64),
    );
    if (!online) {
      throw new TypeError("offline");
    }
    return Response.json({
      ap_user_id: login.owner,
      models: ["gpt-6.1-sol"],
      model_configurations: { "gpt-6.1-sol": { max_input_tokens: 922000 } },
    });
  });
  vi.stubGlobal("fetch", fetchModel);
  try {
    for (const [i, state] of states.entries()) {
      login.owner = String(i);
      const file = path.join(state, "openclaw.json");
      vi.stubEnv("OPENCLAW_STATE_DIR", state);
      vi.stubEnv("OPENCLAW_CONFIG_PATH", file);
      vi.stubEnv("OPENCLAW_AGENT_DIR", undefined);
      vi.stubEnv("OPENCLAW_OAUTH_DIR", undefined);
      await writeFile(
        file,
        JSON.stringify({
          auth: { profiles: { "vllm:manual": { provider: "vllm", mode: "api_key" } } },
          models: {
            providers: {
              vllm: {
                api: "openai-completions",
                baseUrl: "https://models.example.invalid/v1",
                apiKey: "vllm:manual",
                models: [
                  { id: "gpt-6.1-sol", name: "Managed", contextWindow: 128000, maxTokens: 8192 },
                ],
              },
            },
          },
        }),
      );
      await upsertAuthProfileWithLockOrThrow({
        profileId: "vllm:manual",
        credential: { type: "api_key", provider: "vllm", key: "synthetic-" + i },
      });
      const deferred: WorkspaceModelRefresh[] = [];
      const before = fetchModel.mock.calls.length;
      expect(
        await syncWorkspaceModelWindow(await readConfigFileSnapshot(), { warn: vi.fn() }, (run) =>
          deferred.push(run),
        ),
      ).toBe(false);
      expect(fetchModel).toHaveBeenCalledTimes(before);
      expect(deferred).toHaveLength(1);
      const run = deferred[0];
      if (!run) {
        throw new Error("Model sync was not scheduled");
      }
      const controller = new AbortController();
      await run(AbortSignal.abort());
      login.active = false;
      await run(controller.signal);
      login.active = true;
      expect(fetchModel).toHaveBeenCalledTimes(before);
      fetchModel.mockImplementationOnce(async () => {
        login.active = false;
        return Response.json({
          ap_user_id: login.owner,
          models: ["gpt-6.1-sol"],
          model_configurations: { "gpt-6.1-sol": { max_input_tokens: 333333 } },
        });
      });
      await run(controller.signal);
      expect(
        JSON.parse(await readFile(file, "utf8")).models.providers.vllm.models[0].contextWindow,
      ).toBe(128000);
      login.active = true;
      await run(controller.signal);
      expect(
        JSON.parse(await readFile(file, "utf8")).models.providers.vllm.models[0].contextWindow,
      ).toBe(922000);
      for (const expected of [256000, 922000]) {
        online = expected !== 256000;
        expect(
          await syncWorkspaceModelWindow(await readConfigFileSnapshot(), { warn: vi.fn() }),
        ).toBe(true);
        expect(
          JSON.parse(await readFile(file, "utf8")).models.providers.vllm.models[0],
        ).toMatchObject({ contextWindow: expected, maxTokens: 8192 });
      }
      expect(
        await syncWorkspaceModelWindow(await readConfigFileSnapshot(), { warn: vi.fn() }),
      ).toBe(false);
    }
    expect(fetchModel).toHaveBeenCalledTimes(10);
  } finally {
    await closeOpenClawAgentDatabasesAsync();
    await closeOpenClawStateDatabaseAsync();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await Promise.all(states.map((state) => rm(state, { recursive: true, force: true })));
  }
});
