import { t } from "../lib/reactive/i18n.ts";
import type { ExecApprovalRequest } from "./exec-approval.ts";

export function googleSearchTitle(pluginId: string | null | undefined, title: string | undefined) {
  if (
    pluginId !== "google-workspace" ||
    (title !== "Search Gmail" && title !== "Search Google Drive")
  ) {
    return undefined;
  }
  return t("common.search") + " " + title.slice("Search ".length);
}

export function approvalTitle(active: ExecApprovalRequest): string {
  if (active.kind === "exec" && active.request.streamProposal) {
    return active.request.streamProposal.name;
  }
  const service = googleSearchTitle(active.pluginId, active.pluginTitle);
  if (service) {
    return service;
  }
  return active.kind !== "exec"
    ? (active.pluginTitle ?? t("execApproval.pluginApprovalNeeded"))
    : t("execApproval.execApprovalNeeded");
}
