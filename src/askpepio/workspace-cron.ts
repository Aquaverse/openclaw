import { resolveAgentDir, tryResolveAmbientOwnerAgentId } from "../agents/agent-scope-config.js";
import { findPersistedAuthProfileCredentialAsync } from "../agents/auth-profiles.js";
import type { AuthProfileAuthorization } from "../agents/auth-profiles/authorization-contract.js";
import { captureAuthProfileAuthorization } from "../agents/auth-profiles/authorization.js";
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
import { resolveDefaultCronStorePath } from "../cron/store/paths.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { activeWorkspaceModelEndpoint, captureWorkspaceLogin } from "./browser-login.js";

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
  const endpoint = activeWorkspaceModelEndpoint()?.replace(/\/+$/, "");
  const provider = workspaceModel.provider;
  const profileId = provider + ":manual";
  const route = cfg.models?.providers?.[provider];
  const currentLogin =
    storePath === resolveDefaultCronStorePath(process.env) &&
    endpoint &&
    route?.baseUrl.replace(/\/+$/, "") === endpoint &&
    (route.apiKey === profileId ||
      (route.apiKey === undefined &&
        cfg.auth?.profiles?.[profileId]?.provider === provider &&
        cfg.auth.profiles[profileId].mode === "api_key"))
      ? captureWorkspaceLogin()
      : undefined;
  let verifiedAgent: boolean | undefined;
  for (const row of jobs) {
    const builtin =
      (receipt?.phase === "complete" && row.id === receipt.jobId) ||
      row.declarationKey === dreamingDeclaration;
    if (!builtin && !currentLogin) {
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
        (builtin && job.payload.model && job.payload.model !== workspaceRef) ||
        resolveCronJobEffectiveAgentId(job, tryResolveAmbientOwnerAgentId(cfg)) !== "main"
      ) {
        continue;
      }
      const payloadModel = job.payload.model;
      const revision = resolveCronJobConfigRevision(job);
      if (!builtin) {
        // This scheduler is scoped to the unlocked workspace. Renew only the
        // authorization of an automatically selected managed profile. Preserve
        // user pins, model, runtime, disabled state and all delivery settings.
        const prior = job.inferenceBinding;
        if (
          !currentLogin ||
          // User schedules also carry idempotency keys. Leave namespaced declarations alone.
          job.declarationKey?.includes(":") ||
          prior?.source !== "auto" ||
          prior.provider !== provider ||
          prior.profileId !== profileId ||
          prior.authRequirement !== "api-key" ||
          payloadModel?.includes("@")
        ) {
          continue;
        }
        const assertCurrent = () => {
          if (!currentLogin()) {
            throw new Error("Workspace changed during automation setup");
          }
        };
        assertCurrent();
        const agentDir = resolveAgentDir(cfg, "main");
        if (verifiedAgent === undefined) {
          const workspace = await findPersistedAuthProfileCredentialAsync({ profileId });
          const agent = await findPersistedAuthProfileCredentialAsync({ profileId, agentDir });
          verifiedAgent =
            workspace?.type === "api_key" &&
            workspace.provider === provider &&
            Boolean(workspace.key?.trim()) &&
            agent?.type === "api_key" &&
            agent.provider === provider &&
            agent.key === workspace.key;
        }
        if (!verifiedAgent) {
          continue;
        }
        const authority = await captureAuthProfileAuthorization({
          profileId,
          cfg,
          agentDir,
          assertCurrent,
        });
        try {
          if (authority.authorizationId === prior.authorizationId) {
            continue;
          }
          const resume =
            !job.enabled &&
            job.state.autoDisabled?.reason === "consecutive-failures" &&
            job.state.lastError?.includes("signed in again or replaced since the job recorded it");
          await cron.updateWithPrecondition(
            job.id,
            resume ? { enabled: true } : {},
            (current) => {
              if (resolveCronJobConfigRevision(current) !== revision) {
                throw new Error("Automation changed during account setup");
              }
            },
            {
              inferenceBinding: { ...prior, authorizationId: authority.authorizationId },
              commitGuard: () => {
                assertCurrent();
                authority.assertCurrent();
              },
            },
          );
        } finally {
          authority.dispose();
        }
        continue;
      }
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
