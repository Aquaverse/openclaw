import type { PersonalGitHubStatus } from "../../../../packages/gateway-protocol/src/schema/users.ts";
import type { GatewayBrowserClient } from "../../api/gateway.ts";

// A renewal problem does not revoke a still-valid, verified Personal grant.
// Never infer access from a shared account, a stale probe or an unknown lifetime.
export function personalAccessDuringRenewalIssue(status: PersonalGitHubStatus | null | undefined) {
  return (
    status?.state === "connected" &&
    Boolean(status.account) &&
    !status.stale &&
    (status.refreshState === "failed" || status.refreshState === "expired") &&
    (status.accessExpiresAtMs ?? 0) > Date.now()
  );
}

export function personalReconnectRequired(status: PersonalGitHubStatus | null | undefined) {
  return (
    status?.state === "unavailable" ||
    ((status?.refreshState === "failed" || status?.refreshState === "expired") &&
      !personalAccessDuringRenewalIssue(status))
  );
}

// Only the connection page supplies the authenticated hello object. Never share
// device codes, system credentials or the result of an authorization decision.
type Display = {
  client: GatewayBrowserClient;
  profileId: string;
  personal: PersonalGitHubStatus;
  checkAfter: number;
};
const cards = new WeakMap<object, Display>();

export function personalGitHubDisplay() {
  let scope: object | undefined;
  let current: Display | undefined;
  return {
    sync(
      hello: object | undefined,
      client: GatewayBrowserClient | null,
      profileId: string | undefined,
    ) {
      if (scope && scope !== hello) {
        cards.delete(scope);
      }
      scope = hello;
      current = scope ? cards.get(scope) : undefined;
      if (current && (current.client !== client || current.profileId !== profileId)) {
        this.clear();
      }
      return current?.personal;
    },
    fresh() {
      return current && scope && cards.get(scope) === current && Date.now() < current.checkAfter;
    },
    save(client: GatewayBrowserClient, profileId: string, personal: PersonalGitHubStatus) {
      if (!scope || personal.pending || !personal.account || personal.stale) {
        this.clear();
        return;
      }
      const now = Date.now();
      const ttl =
        personal.state === "connected" && personal.refreshState === "available" ? 60_000 : 30_000;
      const checkAfter =
        personal.state === "connected"
          ? Math.min(now + ttl, personal.accessExpiresAtMs ?? Infinity)
          : now + ttl;
      current = { client, profileId, personal, checkAfter };
      cards.set(scope, current);
    },
    clear() {
      if (scope) {
        cards.delete(scope);
      }
      current = undefined;
    },
  };
}
