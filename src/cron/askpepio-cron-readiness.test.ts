import { randomBytes, randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { createDefaultDeps } from "../cli/deps.js";
import { setRuntimeConfigSnapshot } from "../config/runtime-snapshot.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { createTestGatewayScheduler } from "../test-utils/gateway-scheduler-clock.js";
import { withOpenClawTestState } from "../test-utils/openclaw-test-state.js";

it("starts the managed scheduler only after the workspace is unlocked and its key exists", async () =>
  withOpenClawTestState(
    {
      label: "managed-cron-ready",
      env: {
        ASK_PEPIO_ACCOUNTS_BASE_URL: "https://accounts.invalid",
        ASKPEPIO_DEV_WEB_MANAGED: "1",
        OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL: "https://models.invalid/v1",
        OPENCLAW_SKIP_CRON: "0",
      },
    },
    async (state) => {
      const { activeWorkspaceModelEndpoint } = await import("../askpepio/browser-login.js");
      const { buildGatewayCronService } = await import("../gateway/server-cron.js");
      await state.writeText(
        "desktop-account/browser-owner",
        randomUUID() + "\n" + randomBytes(32).toString("hex"),
      );
      // Under the installed Node runtime this reads the app resource; under the dev runtime it reads the launcher environment.
      const baseUrl = activeWorkspaceModelEndpoint();
      expect(baseUrl).toBeTruthy();
      const cfg: OpenClawConfig = {
        agents: {
          defaults: { model: "vllm/test", systemAgent: { agentId: "main" } },
          entries: { main: { agentDir: state.agentDir(), workspace: state.workspaceDir } },
        },
        models: {
          providers: {
            vllm: {
              api: "openai-completions",
              apiKey: "vllm:manual",
              baseUrl: baseUrl!,
              models: [],
            },
          },
        },
        cron: { enabled: true },
      };
      await state.writeConfig(cfg);
      setRuntimeConfigSnapshot(cfg);
      await state.writeAuthProfiles({ version: 1, profiles: {} });
      const service = buildGatewayCronService({
        cfg,
        scheduler: createTestGatewayScheduler(),
        storePath: state.statePath("cron", "jobs.json"),
        deps: createDefaultDeps(),
        broadcast() {},
      });
      try {
        await expect(service.cron.start()).rejects.toThrow("Waiting for the AskPepio account");
        const marker = await state.writeText("desktop-account/sign-in-required", baseUrl!);
        await state.writeAuthProfiles({
          version: 1,
          profiles: { "vllm:manual": { type: "api_key", provider: "vllm", key: "synthetic" } },
        });
        await expect(service.cron.start()).rejects.toThrow("Waiting for the AskPepio account");
        await unlink(marker);
        const { hasWorkspaceCronCredential } = await import("../askpepio/workspace-cron.js");
        const legacy = structuredClone(cfg);
        delete legacy.models?.providers?.vllm?.apiKey;
        expect(await hasWorkspaceCronCredential(legacy)).toBe(false);
        legacy.auth = { profiles: { "vllm:manual": { provider: "vllm", mode: "api_key" } } };
        expect(await hasWorkspaceCronCredential(legacy)).toBe(true);
        await service.cron.start();
        expect((await service.cron.status()).enabled).toBe(true);
        const job = await service.cron.add({
          name: "Morning report",
          enabled: true,
          schedule: { kind: "every", everyMs: 3600000 },
          sessionTarget: "main",
          wakeMode: "now",
          payload: { kind: "systemEvent", text: "Synthetic report" },
        });
        const createBound = (source: "user" | "auto", enabled: boolean, declarationKey?: string) =>
          service.cron.add(
            {
              name: "Scheduled summary",
              declarationKey,
              enabled,
              schedule: { kind: "every", everyMs: 3600000 },
              sessionTarget: "isolated",
              wakeMode: "now",
              payload: { kind: "agentTurn", message: "Synthetic report" },
            },
            {
              inferenceBinding: {
                version: 1,
                provider: "vllm",
                profileId: "vllm:manual",
                source,
                authRequirement: "api-key",
                authorizationId: "a".repeat(64),
              },
            },
          );
        const auto = await createBound("auto", true);
        const declared = await createBound("auto", true, "weekday-report");
        const managed = await createBound("auto", true, "plugin:report");
        const paused = await createBound("auto", false);
        const pinned = await createBound("user", true);
        const github = await import("../agents/github-oauth-client.js");
        const refreshGithub = vi.spyOn(github, "clearGitHubCredentialVerificationCache");
        const stop = vi.spyOn(service.cron, "stop");
        await state.writeText("desktop-account/sign-in-required", baseUrl!);
        await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
        await expect(service.cron.start()).rejects.toThrow("Waiting for the AskPepio account");
        await unlink(marker);
        await service.cron.start();
        expect((await service.cron.status()).enabled).toBe(true);
        expect(refreshGithub).toHaveBeenCalledOnce();
        refreshGithub.mockRestore();
        const renewed = await service.cron.readJob(auto.id);
        expect(renewed?.inferenceBinding?.authorizationId).toMatch(/^[a-f0-9]{64}$/);
        expect(renewed?.inferenceBinding?.authorizationId).not.toBe("a".repeat(64));
        expect((await service.cron.readJob(declared.id))?.inferenceBinding?.authorizationId).toBe(
          renewed?.inferenceBinding?.authorizationId,
        );
        expect((await service.cron.readJob(managed.id))?.inferenceBinding?.authorizationId).toBe(
          "a".repeat(64),
        );
        expect(renewed?.inferenceBinding?.source).toBe("auto");
        expect((await service.cron.readJob(paused.id))?.enabled).toBe(false);
        expect((await service.cron.readJob(pinned.id))?.inferenceBinding?.authorizationId).toBe(
          "a".repeat(64),
        );
        expect(await service.cron.readJob(job.id)).toMatchObject({
          enabled: true,
          state: { nextRunAtMs: expect.any(Number) },
        });
      } finally {
        await service.cron.stopAndDrain?.();
      }
    },
  ));
