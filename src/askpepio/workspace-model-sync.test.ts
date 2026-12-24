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
  captureWorkspaceLogin: () => () => login.active,
  activeWorkspaceModelEndpoint: () => "https://models.example.invalid/v1",
}));

it("discovers each workspace with its own Virtual Key and keeps its last catalog offline", async () => {
  const states = await Promise.all(
    ["one", "two"].map((id) => mkdtemp(path.join(os.tmpdir(), "askpepio-model-" + id))),
  );
  let online = true;
  const fetchModel = vi.fn(async (_url: URL, options: RequestInit) => {
    expect(String(_url)).toBe("https://models.example.invalid/v1/models");
    expect(new Headers(options.headers).get("authorization")).toBe(
      "Bearer synthetic-" + login.owner,
    );
    if (!online) {
      throw new TypeError("offline");
    }
    return Response.json({
      data: [
        { id: "gpt-6.1-sol", model_info: { max_input_tokens: 922000, supports_vision: true } },
        { id: "second-" + login.owner, max_input_tokens: 64000, supports_vision: false },
      ],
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
                ...(i === 0 ? { apiKey: "vllm:manual" } : {}),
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
          data: [{ id: "gpt-6.1-sol", max_input_tokens: 333333 }],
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
      const saved = await readFile(file, "utf8");
      expect(
        JSON.parse(saved).models.providers.vllm.models.map((row: { id: string }) => row.id),
      ).toEqual(["gpt-6.1-sol", "second-" + i]);
      for (const available of [false, true]) {
        online = available;
        const warn = vi.fn();
        expect(await syncWorkspaceModelWindow(await readConfigFileSnapshot(), { warn })).toBe(
          false,
        );
        if (!available) {
          expect(warn).toHaveBeenCalledWith(expect.stringContaining("startup discovery failed"));
          expect(warn.mock.calls.flat().join(" ")).not.toMatch(/synthetic|example.invalid/);
        }
        expect(await readFile(file, "utf8")).toBe(saved);
        expect(JSON.parse(saved).models.providers.vllm.models[0]).toMatchObject({
          contextWindow: 922000,
          maxTokens: 8192,
        });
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
