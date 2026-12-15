import { tryResolveAmbientOwnerAgentId } from "../agents/agent-scope-config.js";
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

export const dreamingDeclaration = "memory-core:memory-dreaming-promotion";

// Account setup writes the virtual key into this workspace's provider:manual profile.
async function withWorkspaceBinding<T>(
  cfg: OpenClawConfig,
  agentId: string,
  session: SessionEntry | undefined,
  commit: (binding: CronInferenceBinding | undefined, assertCurrent: () => void) => Promise<T>,
) {
  const { provider } = resolveDefaultModelForAgent({ cfg, agentId });
  let authority: AuthProfileAuthorization | undefined;
  try {
    const binding = await captureCronInferenceBinding({
      cfg,
      agentId,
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
    return await commit(binding ?? undefined, () => authority?.assertCurrent());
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
  return withWorkspaceBinding(cfg, agentId, undefined, (inferenceBinding, assertCurrent) =>
    cron.add(job, {
      inferenceBinding,
      commitGuard: () => {
        commitGuard();
        assertCurrent();
      },
    }),
  );
}

export async function repairWorkspaceCronAccounts(
  cfg: OpenClawConfig,
  cron: Pick<CronServiceContract, "list" | "readJob" | "updateWithPrecondition">,
  storePath: string,
) {
  const jobs = await cron.list({ includeDisabled: true });
  const receipt = (await readDefaultProactiveJobReceiptsAsync(storePath, ["main"])).main;
  for (const row of jobs) {
    if (
      !(receipt?.phase === "complete" && row.id === receipt.jobId) &&
      row.declarationKey !== dreamingDeclaration
    )
      continue;
    try {
      const job = await cron.readJob(row.id);
      if (
        !job ||
        job.inferenceBinding ||
        job.runtimeAuthority ||
        job.runtimeAuthorityRecoveryRequired ||
        job.payload.kind !== "agentTurn" ||
        job.payload.model ||
        resolveCronJobEffectiveAgentId(job, tryResolveAmbientOwnerAgentId(cfg)) !== "main"
      )
        continue;
      const revision = resolveCronJobConfigRevision(job);
      const { initialSessionEntry } = await prepareCronInferenceDiagnosticSession({
        cfg,
        agentId: "main",
        job,
      });
      if (initialSessionEntry?.modelSelectionLocked) continue;
      await withWorkspaceBinding(
        cfg,
        "main",
        initialSessionEntry,
        async (inferenceBinding, commitGuard) => {
          if (inferenceBinding)
            await cron.updateWithPrecondition(
              job.id,
              {},
              (current) => {
                if (revision !== resolveCronJobConfigRevision(current))
                  throw new Error("Automation changed during account setup");
              },
              { inferenceBinding, commitGuard },
            );
        },
      );
    } catch (error) {
      createSubsystemLogger("askpepio").warn(`Automation ${row.id}: ${String(error)}`);
    }
  }
}
