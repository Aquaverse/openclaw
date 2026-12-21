import { tryResolveAmbientOwnerAgentId } from "../agents/agent-scope-config.js";
import { findPersistedAuthProfileCredentialAsync } from "../agents/auth-profiles.js";
import type { AuthProfileAuthorization } from "../agents/auth-profiles/authorization-contract.js";
import { resolveDefaultModelForAgent } from "../agents/model-selection.js";
import { readRuntimeConfig } from "../config/runtime-snapshot.js";
import type { SessionEntry } from "../config/sessions/types.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { resolveCronJobEffectiveAgentId } from "../cron/agent-id.js";
import { resolveCronJobConfigRevision } from "../cron/config-revision.js";
import type { CronInferenceBinding } from "../cron/inference-binding.js";
import { captureCronInferenceBinding } from "../cron/inference-binding.runtime.js";
import { prepareCronInferenceDiagnosticSession } from "../cron/inference-diagnostics.js";
import { readDefaultProactiveJobReceiptsAsync } from "../cron/proactive-job-receipt.js";
import type { CronServiceContract } from "../cron/service-contract.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { activeWorkspaceModelEndpoint } from "./browser-login.js";

export async function hasWorkspaceCronCredential(cfg: OpenClawConfig): Promise<boolean> {
  const endpoint = activeWorkspaceModelEndpoint()?.replace(/\/+$/, "");
  if (!endpoint) {
    return false;
  }
  for (const [id, provider] of Object.entries(cfg.models?.providers ?? {})) {
    const profileId = id + ":manual";
    const profile = cfg.auth?.profiles?.[profileId];
    const legacyProfile =
      provider.apiKey === undefined && profile?.provider === id && profile.mode === "api_key";
    if (
      provider.baseUrl.replace(/\/+$/, "") !== endpoint ||
      (provider.apiKey !== profileId && !legacyProfile)
    ) {
      continue;
    }
    const credential = await findPersistedAuthProfileCredentialAsync({ profileId });
    if (credential?.type === "api_key" && credential.provider === id && credential.key?.trim()) {
      return true;
    }
  }
  return false;
}

export const dreamingDeclaration = "memory-core:memory-dreaming-promotion";

// Account setup writes the virtual key into this workspace's provider:manual profile.
async function withWorkspaceBinding<T>(
  cfg: OpenClawConfig,
  agentId: string,
  session: SessionEntry | undefined,
  commit: (
    binding: CronInferenceBinding | undefined,
    assertCurrent: () => void,
    modelOverride?: string,
  ) => Promise<T>,
) {
  const { provider, model } = resolveDefaultModelForAgent({ cfg });
  const main = resolveDefaultModelForAgent({ cfg, agentId });
  const ref = provider + "/" + model;
  const modelOverride = main.provider !== provider || main.model !== model ? ref : undefined;
  let authority: AuthProfileAuthorization | undefined;
  try {
    const binding = await captureCronInferenceBinding({
      cfg,
      agentId,
      model: ref + "@" + provider + ":manual",
      sessionEntry: session,
      executionSessionEntry: session,
      runtimeSessionEntry: session,
      authorizeProfile: async (profileId) => {
        if (profileId !== provider + ":manual") {
          throw new Error(
            "The selected automation account differs from the managed workspace account.",
          );
        }
        return undefined;
      },
      retainAuthorization: (captured) => {
        authority = captured;
      },
    });
    return await commit(binding ?? undefined, () => authority?.assertCurrent(), modelOverride);
  } finally {
    authority?.dispose();
  }
}

export async function addWorkspaceDreamingJob(
  cron: Pick<CronServiceContract, "add">,
  job: Parameters<CronServiceContract["add"]>[0],
  commitGuard: () => void,
) {
  const cfg = readRuntimeConfig();
  const agentId = resolveCronJobEffectiveAgentId(job, tryResolveAmbientOwnerAgentId(cfg));
  return withWorkspaceBinding(
    cfg,
    agentId,
    undefined,
    (inferenceBinding, assertCurrent, modelOverride) =>
      cron.add(
        modelOverride && job.payload.kind === "agentTurn"
          ? { ...job, payload: { ...job.payload, model: modelOverride } }
          : job,
        {
          inferenceBinding,
          commitGuard: () => {
            commitGuard();
            assertCurrent();
          },
        },
      ),
  );
}

export async function repairWorkspaceCronAccounts(
  cfg: OpenClawConfig,
  cron: Pick<CronServiceContract, "list" | "readJob" | "updateWithPrecondition">,
  storePath: string,
) {
  const workspaceModel = resolveDefaultModelForAgent({ cfg });
  const workspaceRef = workspaceModel.provider + "/" + workspaceModel.model;
  const jobs = await cron.list({ includeDisabled: true });
  const receipt = (await readDefaultProactiveJobReceiptsAsync(storePath, ["main"])).main;
  for (const row of jobs) {
    if (
      !(receipt?.phase === "complete" && row.id === receipt.jobId) &&
      row.declarationKey !== dreamingDeclaration
    ) {
      continue;
    }
    try {
      const job = await cron.readJob(row.id);
      if (
        !job ||
        (job.schedule.kind !== "every" && job.schedule.kind !== "cron") ||
        job.runtimeAuthority ||
        job.runtimeAuthorityRecoveryRequired ||
        job.payload.kind !== "agentTurn" ||
        (job.payload.model && job.payload.model !== workspaceRef) ||
        resolveCronJobEffectiveAgentId(job, tryResolveAmbientOwnerAgentId(cfg)) !== "main"
      ) {
        continue;
      }
      const payloadModel = job.payload.model;
      const revision = resolveCronJobConfigRevision(job);
      const { initialSessionEntry } = await prepareCronInferenceDiagnosticSession({
        cfg,
        agentId: "main",
        job,
      });
      if (
        initialSessionEntry?.modelSelectionLocked ||
        (initialSessionEntry?.modelOverride &&
          (initialSessionEntry.modelOverride !== workspaceModel.model ||
            (initialSessionEntry.providerOverride &&
              initialSessionEntry.providerOverride !== workspaceModel.provider)))
      ) {
        continue;
      }
      await withWorkspaceBinding(
        cfg,
        "main",
        initialSessionEntry,
        async (inferenceBinding, commitGuard, modelOverride) => {
          if (!inferenceBinding) {
            return;
          }
          const previous = job.inferenceBinding;
          if (
            previous?.authorizationId === inferenceBinding.authorizationId &&
            previous.profileId === inferenceBinding.profileId &&
            (!modelOverride || payloadModel === modelOverride)
          ) {
            return;
          }
          // Only a changed credential justifies rearming a failure-stopped job.
          // An unchanged binding must not reset the scheduler's failure limit on every restart.
          const resume = !job.enabled && job.state.autoDisabled?.reason === "consecutive-failures";
          await cron.updateWithPrecondition(
            job.id,
            {
              ...(resume ? { enabled: true } : {}),
              ...(modelOverride ? { payload: { kind: "agentTurn", model: modelOverride } } : {}),
            },
            (current) => {
              if (revision !== resolveCronJobConfigRevision(current)) {
                throw new Error("Automation changed during account setup");
              }
            },
            { inferenceBinding, commitGuard },
          );
        },
      );
    } catch (error) {
      createSubsystemLogger("askpepio").warn(`Automation ${row.id}: ${String(error)}`);
    }
  }
  return receipt?.jobId;
}
