import { expect, it, vi } from "vitest";
import {
  addWorkspaceDreamingJob,
  dreamingDeclaration,
  repairWorkspaceCronAccounts,
} from "../askpepio/workspace-cron.js";
import { createTestModelDefinition } from "../commands/test-runtime-config-helpers.js";
import { setRuntimeConfigSnapshot } from "../config/runtime-snapshot.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { provisionDefaultProactiveJob } from "../cron/default-proactive-job.js";
import { CronService } from "../cron/service.js";
import { createNoopLogger } from "../cron/service.test-harness.js";
import { createTestGatewayScheduler } from "../test-utils/gateway-scheduler-clock.js";
import { withOpenClawTestState } from "../test-utils/openclaw-test-state.js";

it("retains account-local bindings for the built-in default-model jobs across startup", async () =>
  withOpenClawTestState({ label: "askpepio-cron" }, async (state) => {
    const cfg: OpenClawConfig = {
      agents: {
        defaults: { model: "vllm/test", systemAgent: { agentId: "main" } },
        entries: { main: { agentDir: state.agentDir(), workspace: state.workspaceDir } },
      },
      models: {
        providers: {
          vllm: {
            api: "openai-completions",
            baseUrl: "http://127.0.0.1:9/v1",
            models: [createTestModelDefinition("test")],
          },
        },
      },
    };
    await state.writeConfig(cfg);
    setRuntimeConfigSnapshot(cfg);
    await state.writeAuthProfiles({
      version: 1,
      profiles: { "vllm:manual": { type: "api_key", provider: "vllm", key: "synthetic" } },
    });
    const storePath = state.statePath("cron", "jobs.json");
    const cron = new CronService({
      scheduler: createTestGatewayScheduler(),
      storePath,
      defaultAgentId: "main",
      cronEnabled: false,
      log: createNoopLogger(),
      enqueueSystemEvent: vi.fn(),
      runIsolatedAgentJob: vi.fn(),
    });
    try {
      const proactive = await provisionDefaultProactiveJob(cfg, "main", { cadenceMs: 60000 });
      expect(proactive).toBeDefined();
      const input = {
        agentId: "main",
        name: "Sample",
        enabled: false,
        schedule: { kind: "every" as const, everyMs: 60000 },
        wakeMode: "now" as const,
        sessionTarget: "isolated",
        payload: { kind: "agentTurn" as const, message: "Example" },
      } as const;
      const authored = await cron.add(input);
      const managedInput = { ...input, declarationKey: dreamingDeclaration };
      const oldDreaming = await cron.add(managedInput);
      await repairWorkspaceCronAccounts(cfg, cron, storePath);
      for (const id of [proactive!.id, oldDreaming.id]) {
        const job = await cron.readJob(id);
        expect(job?.inferenceBinding?.profileId).toBe("vllm:manual");
        expect(job?.payload).not.toHaveProperty("model");
      }
      expect((await cron.readJob(authored.id))?.inferenceBinding).toBeUndefined();
      const first = await cron.readJob(proactive!.id);
      await repairWorkspaceCronAccounts(cfg, cron, storePath);
      expect(await cron.readJob(proactive!.id)).toEqual(first);
      await cron.remove(oldDreaming.id);
      const fresh = await addWorkspaceDreamingJob(cron, managedInput, () => {});
      expect((await cron.readJob(fresh.id))?.inferenceBinding?.authorizationId).toBe(
        first?.inferenceBinding?.authorizationId,
      );
    } finally {
      cron.stop();
    }
  }));
