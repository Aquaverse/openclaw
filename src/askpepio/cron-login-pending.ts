import type { OpenClawConfig } from "../config/types.openclaw.js";
import { isManagedMaintenanceJob } from "../cron/maintenance-job.js";
import type { CronServiceContract } from "../cron/service-contract.js";
import type { CronEvent, CronJob } from "../cron/types.js";
import type { GatewayRequestContext } from "../gateway/server-methods/types.js";

export class AskPepioCronLoginPending extends Error {
  constructor() {
    super("Waiting for the AskPepio account and its model credential");
  }
}

export function createWorkspaceCronLifecycle(
  cfg: OpenClawConfig,
  storePath: string,
  getContext?: () => GatewayRequestContext | undefined,
) {
  let proactiveJobId: string | undefined;
  let unsubscribe: (() => void) | undefined;
  let instance:
    | ReturnType<typeof import("./workspace-reporting.js").bindWorkspaceReporting>
    | undefined;
  const logOnlyFailure = (job: CronJob) =>
    job.id === proactiveJobId || isManagedMaintenanceJob(job);
  return {
    userRun(event: CronEvent, job?: CronJob) {
      instance?.changed();
      if (
        !job ||
        logOnlyFailure(job) ||
        (event.action !== "started" && event.action !== "finished")
      ) {
        return false;
      }
      instance?.record(event);
      return true;
    },
    logOnlyFailure,
    started() {
      instance?.start();
    },
    stop() {
      instance?.stop();
      instance = undefined;
      unsubscribe?.();
      unsubscribe = undefined;
    },
    async prepare(cron: CronServiceContract, stopped: () => boolean, enabled = true) {
      const account = await import("./browser-login.js");
      const managed = account.requiresAskPepioLogin();
      if (
        (!enabled && (!managed || !account.hasActiveAskPepioWorkspace())) ||
        (!managed && !account.hasAskPepioCronWorkspace(cfg))
      ) {
        return;
      }
      const { hasWorkspaceCronCredential, repairWorkspaceCronAccounts } =
        await import("./workspace-cron.js");
      if (enabled && managed && !(await hasWorkspaceCronCredential(cfg))) {
        throw new AskPepioCronLoginPending();
      }
      if (stopped()) {
        return;
      }
      if (managed) {
        const github = await import("../agents/github-oauth-client.js");
        if (stopped()) {
          return;
        }
        if (!account.activeWorkspaceModelEndpoint()) {
          throw new AskPepioCronLoginPending();
        }
        if (!unsubscribe) {
          // Re-resolve existing credentials after login, never grant or copy a connection.
          unsubscribe = account.onWorkspaceLogout(() => cron.stop());
          github.clearGitHubCredentialVerificationCache();
        }
      }
      if (enabled) {
        proactiveJobId = await repairWorkspaceCronAccounts(cfg, cron, storePath);
      }
      if (managed && !stopped() && !instance && getContext) {
        const { bindWorkspaceReporting } = await import("./workspace-reporting.js");
        const { resolveStateDir } = await import("../config/state-dir.js");
        if (!stopped()) {
          instance = bindWorkspaceReporting(
            resolveStateDir() + "/desktop-account",
            cron,
            getContext,
            enabled,
          );
          await instance.prepared;
        }
      }
    },
  };
}
