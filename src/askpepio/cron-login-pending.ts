import type { OpenClawConfig } from "../config/types.openclaw.js";
import type { CronServiceContract } from "../cron/service-contract.js";

export class AskPepioCronLoginPending extends Error {
  constructor() {
    super("Waiting for the AskPepio account and its model credential");
  }
}

export async function prepareWorkspaceCronStart(
  cfg: OpenClawConfig,
  cron: CronServiceContract,
  storePath: string,
) {
  const { hasAskPepioCronWorkspace, requiresAskPepioCronLogin } =
    await import("./browser-login.js");
  const managed = requiresAskPepioCronLogin();
  if (!managed && !hasAskPepioCronWorkspace(cfg)) return;
  const { hasWorkspaceCronCredential, repairWorkspaceCronAccounts } =
    await import("./workspace-cron.js");
  if (managed && !(await hasWorkspaceCronCredential(cfg))) throw new AskPepioCronLoginPending();
  return repairWorkspaceCronAccounts(cfg, cron, storePath);
}
