import type { ApplicationGatewaySnapshot } from "../app/context.ts";
import { hasOperatorReadAccess } from "../app/operator-access.ts";
import { buildExternalLinkRel, EXTERNAL_LINK_TARGET } from "../lib/external-link.ts";
import type { createGitHubIdentityView } from "../lib/reactive/domain-github-identity.ts";

export function syncPersonalGitHub(
  identity: ReturnType<typeof createGitHubIdentityView>,
  snapshot: ApplicationGatewaySnapshot,
  clientRevision: number,
) {
  const connected = snapshot.phase === "connected";
  // Local Gateways can expose personal GitHub authorization before their optional user profile
  // projection is populated. Retain a connection-local owner until the durable profile id arrives.
  const profileId = connected
    ? (snapshot.selfUser?.id ?? snapshot.hello?.server?.connId ?? null)
    : null;
  const canRead =
    connected &&
    Boolean(snapshot.hello?.auth) &&
    hasOperatorReadAccess(snapshot.hello?.auth ?? null);
  identity.sync({
    client: snapshot.client,
    connected,
    permissionsReady: connected && Boolean(snapshot.hello),
    target: profileId ? { kind: "personal", profileId } : null,
    statusReadable: canRead,
    configurable: false,
    authorizable: canRead,
    clientRevision,
  });
  identity.ensureVerified();
}

// Route through the same delegated link handler as the manual button, including
// the Mac browser panel and the user's preference to open links externally.
export function openGitHubDevicePage(uri: string) {
  if (uri !== "https://github.com/login/device") {
    return;
  }
  const link = document.createElement("a");
  link.href = uri;
  link.target = EXTERNAL_LINK_TARGET;
  link.rel = buildExternalLinkRel();
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
  }
}
