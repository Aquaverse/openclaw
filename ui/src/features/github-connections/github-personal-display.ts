import type { PersonalGitHubStatus } from "../../../../packages/gateway-protocol/src/schema/users.ts";
import type { GatewayBrowserClient } from "../../api/gateway.ts";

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
      const checkAfter =
        personal.state === "connected" && personal.refreshState === "available"
          ? Math.min(now + 60_000, personal.accessExpiresAtMs ?? Infinity)
          : now + 30_000;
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
