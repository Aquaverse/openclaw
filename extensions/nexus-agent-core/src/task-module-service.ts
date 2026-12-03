// Live service ownership for the Task module: startup reconciliation, maintenance clocks, and shutdown drains.
import type { OpenClawPluginApi } from "../api.js";
import type { createDecisionRuntime } from "./decision-runtime.js";
import type { EventBridge } from "./events.js";
import type { guardBlobStores } from "./evidence/blob-store.js";
import type { EvidenceService } from "./evidence/evidence-service.js";
import type { registerGoalModule } from "./goal-module.js";
import type { PrincipalContext } from "./principal.js";
import type { PurgeService } from "./purge/purge-service.js";
import type { registerScheduleModule } from "./schedule-module.js";
import { recordProcessIncarnation, reconcileEvidenceAtStart } from "./startup-passes.js";
import type { StoreHost } from "./store/host.js";
import type { Principal } from "./store/types.js";
import { repairFsVaultLegacyHardlinks } from "./vault/vault-file-store.js";
import type { VaultService } from "./vault/vault-service.js";
import type { VaultUploadHandler } from "./vault/vault-upload.js";
import type { WatchRuntime } from "./watch-runtime.js";

const TICK_MS = 15_000;
/** Evidence reclaim runs every 4th tick (about once a minute) besides gateway_start and the explicit RPC. */
const MAINTAIN_EVERY_TICKS = 4;
const GOAL_MAINTAIN_MS = 60_000;
const VAULT_MAINTAIN_MS = 60_000;

type TaskStoreServiceParams = {
  api: OpenClawPluginApi;
  host: StoreHost;
  events: EventBridge;
  principalFor: (ctx?: PrincipalContext) => Principal | undefined;
  scheduleModule: ReturnType<typeof registerScheduleModule>;
  goals: ReturnType<typeof registerGoalModule>;
  vault?: VaultService;
  vaultRoot?: string;
  vaultUploads?: VaultUploadHandler;
  runtime?: ReturnType<typeof createDecisionRuntime>;
  watchRuntime?: WatchRuntime;
  evidence?: EvidenceService;
  evidenceBlobs?: ReturnType<typeof guardBlobStores>;
  evidenceBytesUnavailable: () => string | undefined;
  purge?: PurgeService;
  bootId: string | null;
  ownIncarnationId: string;
  processIncarnation: { id?: string };
  claimsEnabled: boolean;
  vaultEnabled: boolean;
  evidenceIncarnationGoneEnabled: boolean;
};

/** Registers the one live owner of Task-module maintenance and process-incarnation state. */
export function registerTaskStoreService(params: TaskStoreServiceParams): void {
  const {
    api,
    host,
    events,
    principalFor,
    scheduleModule,
    goals,
    vault,
    vaultRoot,
    vaultUploads,
    runtime,
    watchRuntime,
    evidence,
    evidenceBlobs,
    evidenceBytesUnavailable,
    purge,
    bootId,
    ownIncarnationId,
    processIncarnation,
    claimsEnabled,
    vaultEnabled,
    evidenceIncarnationGoneEnabled,
  } = params;
  if (api.registrationMode !== "full") {
    return;
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  let incarnationRegistered = false;
  let vaultTimer: ReturnType<typeof setInterval> | undefined;
  let vaultMaintaining = false;
  let goalTimer: ReturnType<typeof setInterval> | undefined;
  let goalMaintaining = false;
  let maintaining = false;
  let resuming = false;

  const maintainGoals = async () => {
    const principal = principalFor();
    if (!goals || !principal || goalMaintaining) {
      return;
    }
    goalMaintaining = true;
    try {
      const report = await goals.maintain(principal);
      if (report.resumed > 0) {
        api.logger.info(`nexus-agent-core: goal maintain resumed ${report.resumed} purge(s)`);
      }
    } catch (error) {
      api.logger.warn(
        `nexus-agent-core: goal maintain failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      goalMaintaining = false;
    }
  };

  const resumePurges = async () => {
    const principal = principalFor();
    if (!purge || !principal || resuming || evidenceBytesUnavailable() !== undefined) {
      return;
    }
    resuming = true;
    try {
      const resumed = await purge.resume(principal);
      if (resumed > 0) {
        api.logger.info(`nexus-agent-core: resumed ${resumed} purge run(s)`);
      }
    } catch (error) {
      api.logger.warn(
        `nexus-agent-core: purge resume failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      resuming = false;
    }
  };

  const maintainVault = async () => {
    const principal = principalFor();
    if (!vault || !principal || !incarnationRegistered || vaultMaintaining) {
      return;
    }
    vaultMaintaining = true;
    try {
      const report = await vault.maintain(principal);
      await vaultUploads?.sweep().catch(() => 0);
      const changed =
        report.reclaimed +
        report.purgesResumed +
        report.inboxDiscarded +
        report.trashPurged +
        report.extracted +
        report.damaged;
      if (changed > 0 || report.errors.length > 0) {
        api.logger.info(
          `nexus-agent-core: vault maintain reclaimed=${report.reclaimed} purgesResumed=${report.purgesResumed} inboxDiscarded=${report.inboxDiscarded} trashPurged=${report.trashPurged} extracted=${report.extracted} damaged=${report.damaged} errors=${report.errors.length}`,
        );
      }
      for (const message of report.errors) {
        api.logger.warn(`nexus-agent-core: vault maintain: ${message}`);
      }
    } catch (error) {
      api.logger.warn(
        `nexus-agent-core: vault maintain failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      vaultMaintaining = false;
    }
  };

  const maintainEvidence = async () => {
    const principal = principalFor();
    if (!evidence || !principal || maintaining || evidenceBytesUnavailable() !== undefined) {
      return;
    }
    maintaining = true;
    try {
      const report = await evidence.maintain(principal);
      if (report.claimed > 0 || report.deleted > 0 || report.tombstonesChecked > 0) {
        api.logger.info(
          `nexus-agent-core: evidence maintain claimed=${report.claimed} deleted=${report.deleted} abandoned=${report.abandonedWithoutObject} skipped=${report.skipped.length} tombstones=${report.tombstonesChecked} reappeared=${report.tombstonesReappeared}`,
        );
      }
    } catch (error) {
      api.logger.warn(
        `nexus-agent-core: evidence maintain failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      maintaining = false;
    }
  };

  api.registerService({
    id: "nexus-task-store",
    reload: { configPrefixes: ["plugins.entries.nexus-agent-core"] },
    async start(ctx) {
      const gatewayEmit = ctx.gatewayEvents?.emit;
      events.attach(
        gatewayEmit
          ? (event, payload, opts) =>
              gatewayEmit(event, payload as Parameters<typeof gatewayEmit>[1], opts)
          : undefined,
      );
      if (vaultRoot) {
        try {
          const repaired = await repairFsVaultLegacyHardlinks(vaultRoot);
          if (repaired > 0) {
            api.logger.info(
              `nexus-agent-core: detached ${repaired} legacy hard-linked vault object${repaired === 1 ? "" : "s"}`,
            );
          }
        } catch (error) {
          api.logger.warn(
            `nexus-agent-core: legacy vault hard-link repair failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      try {
        await host.ready();
      } catch (error) {
        api.logger.error(
          `nexus-agent-core: Task store failed to open: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }
      if (claimsEnabled || vaultEnabled) {
        incarnationRegistered = await recordProcessIncarnation({
          store: host.store,
          principal: principalFor(),
          incarnationId: ownIncarnationId,
          bootId,
          supersedeOthers: evidenceIncarnationGoneEnabled,
          logger: api.logger,
        });
        if (incarnationRegistered) {
          processIncarnation.id = ownIncarnationId;
        }
      }
      await scheduleModule.start();
      if (goals) {
        await maintainGoals();
        goalTimer = setInterval(() => void maintainGoals(), GOAL_MAINTAIN_MS);
        goalTimer.unref?.();
      }
      if (vault && incarnationRegistered) {
        await maintainVault();
        vaultTimer = setInterval(() => void maintainVault(), VAULT_MAINTAIN_MS);
        vaultTimer.unref?.();
      }
      if (runtime) {
        try {
          await runtime.startup();
          await runtime.tick();
          await watchRuntime?.sync({ healExhausted: true });
        } catch (error) {
          api.logger.warn(
            `nexus-agent-core: startup reconciliation failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        let ticks = 0;
        timer = setInterval(() => {
          void runtime.tick();
          void watchRuntime?.sync();
          ticks += 1;
          if (evidence && ticks % MAINTAIN_EVERY_TICKS === 0) {
            void maintainEvidence().then(() => resumePurges());
          }
        }, TICK_MS);
        timer.unref?.();
        if (evidence && evidenceBlobs) {
          const probePrincipal = principalFor();
          if (probePrincipal) {
            try {
              await evidenceBlobs.production(probePrincipal.ownerId);
            } catch {
              // The guard already logged a refusal; any other failure is reported by the reconcile pass.
            }
          }
        }
        if (evidence && incarnationRegistered && evidenceBytesUnavailable() === undefined) {
          await reconcileEvidenceAtStart({
            evidence,
            principal: principalFor(),
            logger: api.logger,
          });
          await maintainEvidence();
          await resumePurges();
        }
      }
    },
    async stop() {
      scheduleModule.stop();
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
      if (vaultTimer) {
        clearInterval(vaultTimer);
        vaultTimer = undefined;
      }
      if (goalTimer) {
        clearInterval(goalTimer);
        goalTimer = undefined;
      }
      events.attach(undefined);
      const [writersSettled, vaultSettled] = await Promise.all([
        evidence ? evidence.drain(3_500) : true,
        vault ? vault.drain(3_500) : true,
      ]);
      if (incarnationRegistered && writersSettled && vaultSettled) {
        try {
          const principal = principalFor();
          if (principal) {
            await host.store.closeIncarnation({
              principal,
              incarnationId: ownIncarnationId,
              now: Date.now(),
            });
          }
        } catch {
          // Best effort: a missing clean-shutdown mark only means the row stays open.
        }
        incarnationRegistered = false;
        if (processIncarnation.id === ownIncarnationId) {
          processIncarnation.id = undefined;
        }
      }
      await host.close();
    },
  });
}
