import type { OpenClawConfig } from "../config/types.openclaw.js";
import { isManagedMaintenanceJob } from "../cron/maintenance-job.js";
import type { CronServiceContract } from "../cron/service-contract.js";
import type { CronEvent, CronJob } from "../cron/types.js";

export class AskPepioCronLoginPending extends Error {
  constructor() {
    super("Waiting for the AskPepio account and its model credential");
  }
}

export function createWorkspaceCronLifecycle(cfg: OpenClawConfig, storePath: string) {
  let proactiveJobId: string | undefined;
  let unsubscribe: (() => void) | undefined;
  let instance: Awaited<ReturnType<typeof import("./dev-instance.js").openDevInstance>>;
  const logOnlyFailure = (job: CronJob) =>
    job.id === proactiveJobId || isManagedMaintenanceJob(job);
  return {
    userRun(event: CronEvent, job?: CronJob) {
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
    stop() {
      instance?.stop();
      instance = undefined;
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
      proactiveJobId = await repairWorkspaceCronAccounts(cfg, cron, storePath);
      if (
        !stopped() &&
        managed &&
        process.env.ASKPEPIO_DEV_WEB_MANAGED === "1" &&
        process.env.OPENCLAW_PROFILE === "dev" &&
        process.env.OPENCLAW_STATE_DIR &&
        !instance
      ) {
        const session = account.workspaceCatalogSession();
        if (!session) {
          return;
        }
        const current = account.captureWorkspaceLogin();
        const { openDevInstance } = await import("./dev-instance.js");
        const reporter = await openDevInstance(
          process.env.OPENCLAW_STATE_DIR + "/desktop-account",
          session.accounts,
          session.owner,
        ).catch(() => {
          console.warn("[AskPepio] Could not open development instance credentials.");
        });
        if (reporter && !stopped() && current()) {
          instance = reporter;
          reporter.start((receipt) => {
            if (!stopped() && current()) {
              void account
                .endDevSession(receipt)
                .then(() => process.kill(process.pid, "SIGTERM"))
                .catch(() => console.warn("[AskPepio] Could not close revoked session."));
            }
          });
        }
      }
    },
  };
}
