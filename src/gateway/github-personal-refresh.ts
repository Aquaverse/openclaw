import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { isRecoverableOAuthRefreshFailure } from "../shared/oauth-refresh-outcome.js";
import {
  canRecoverUserGitHubRefresh,
  type UserGitHubConnected,
  type UserGitHubRefreshMutation,
} from "../state/user-github-connections.types.js";

export type RejectedPersonalCredential = {
  profileId: string;
  accessExpiresAtMs: number;
  assertCurrent: () => void;
};

export function needsRefresh(
  selection: UserGitHubConnected,
  rejected?: RejectedPersonalCredential,
): boolean {
  if (rejected) {
    return (
      selection.profileId === rejected.profileId &&
      selection.accessExpiresAtMs === rejected.accessExpiresAtMs &&
      !selection.refresh &&
      !selection.refreshFailure &&
      selection.refreshExpiresAtMs > Date.now()
    );
  }
  if (selection.refresh?.tokens) {
    return true;
  }
  const now = Date.now();
  if (selection.refreshFailure === "expired" || selection.refreshExpiresAtMs <= now) {
    return false;
  }
  if (selection.refresh) {
    return canRecoverUserGitHubRefresh(selection, now);
  }
  return selection.refreshFailure === "failed" || selection.accessExpiresAtMs <= now + 600000;
}

// Personal GitHub only. A lost response does not prove that the grant survived.
// Spend at most one additional exchange, even across restarts.
export function personalRefreshFailure(
  error: unknown,
  recovery: boolean,
  code?: string,
): Extract<UserGitHubRefreshMutation["result"], { kind: "failed" }> {
  const facts = asOptionalRecord(asOptionalRecord(error)?.oauthRefreshOutcome);
  const reason = facts?.reason;
  if (
    code === "bad_refresh_token" ||
    reason === "invalid_grant" ||
    reason === "expired" ||
    reason === "revoked" ||
    reason === "reused"
  ) {
    return { kind: "failed", failure: "expired", recovery: "closed" };
  }
  if (code) {
    return { kind: "failed", failure: "failed", recovery: "closed" };
  }
  if (isRecoverableOAuthRefreshFailure(error)) {
    // A failed wake probe did not dispatch the POST. Keep the same budget.
    return recovery
      ? { kind: "failed", failure: "failed", recovery: Date.now() + 60000 }
      : { kind: "failed", failure: "failed", restore: true };
  }
  const status = facts?.status;
  const transient =
    facts?.outcome === "unknown" &&
    (!reason || reason === "provider_error") &&
    (status === 429 ||
      (typeof status === "number" && status >= 500 && status < 600) ||
      (status === undefined && facts.phase === "token-response") ||
      (status === 200 && facts.phase === "after-token-response"));
  return {
    kind: "failed",
    failure: "failed",
    recovery: !recovery && transient ? Date.now() + 60000 : "closed",
  };
}
