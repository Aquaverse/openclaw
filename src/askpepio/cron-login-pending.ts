import type { OpenClawConfig } from "../config/types.openclaw.js";
import { isManagedMaintenanceJob } from "../cron/maintenance-job.js";
import type { CronServiceContract } from "../cron/service-contract.js";
import type { CronJob } from "../cron/types.js";

export class AskPepioCronLoginPending extends Error {
  constructor() {
    super("Waiting for the AskPepio account and its model credential");
  }
}

export function createWorkspaceCronLifecycle(cfg: OpenClawConfig, storePath: string) {
  let proactiveJobId: string | undefined;
  let unsubscribe: (() => void) | undefined;
  return {
    logOnlyFailure: (job: CronJob) => job.id === proactiveJobId || isManagedMaintenanceJob(job),
    stop() {
      unsubscribe?.();
      unsubscribe = undefined;
    },
    async prepare(cron: CronServiceContract, stopped: () => boolean) {
      const account = await import("./browser-login.js");
      const managed = account.requiresAskPepioLogin();
      if (!managed && !account.hasAskPepioCronWorkspace(cfg)) {
        return;
      }
      const { hasWorkspaceCronCredential, repairWorkspaceCronAccounts } =
        await import("./workspace-cron.js");
      if (managed && !(await hasWorkspaceCronCredential(cfg))) {
        throw new AskPepioCronLoginPending();
      }
      if (stopped()) {
        return;
      }
      if (managed) {
        if (!account.activeWorkspaceModelEndpoint()) {
          throw new AskPepioCronLoginPending();
        }
        unsubscribe ??= account.onWorkspaceLogout(() => cron.stop());
      }
      proactiveJobId = await repairWorkspaceCronAccounts(cfg, cron, storePath);
    },
  };
}
