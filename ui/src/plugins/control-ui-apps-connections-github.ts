import type { ApplicationGatewaySnapshot } from "../app/context.ts";
import { hasNativeBrowserBridge } from "../app/native-browser-host.ts";
import { postNativeExternalLink } from "../app/native-link-routing.ts";
import { hasOperatorReadAccess } from "../app/operator-access.ts";
import {
  BROWSER_PANEL_TOGGLE_EVENT,
  type BrowserPanelToggleDetail,
} from "../components/panel-toggle-contract.ts";
import { personalReconnectRequired } from "../features/github-connections/github-personal-display.ts";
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
    presentationScope: canRead ? (snapshot.hello ?? undefined) : undefined,
    client: snapshot.client,
    connected,
    permissionsReady: connected && Boolean(snapshot.hello),
    target: profileId ? { kind: "personal", profileId } : null,
    statusReadable: canRead,
    configurable: false,
    authorizable: canRead,
    clientRevision,
  });
  return identity.ensureVerified();
}

export function openGitHubDevicePage(uri: string) {
  if (uri !== "https://github.com/login/device") {
    return;
  }
  if (hasNativeBrowserBridge()) {
    // Both surfaces share the same device flow. The code stays in the app.
    window.dispatchEvent(
      new CustomEvent<BrowserPanelToggleDetail>(BROWSER_PANEL_TOGGLE_EVENT, {
        detail: { open: true, native: true, dock: "right", expanded: false, url: uri },
      }),
    );
    postNativeExternalLink(uri);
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

export function needsGitHubAttention(github: ReturnType<typeof createGitHubIdentityView>) {
  const status = github.read().personal;
  return (
    github.read().verificationFailed ||
    status?.state !== "connected" ||
    personalReconnectRequired(status)
  );
}

// A top-layer modal makes the adjacent native browser inert during device login.
export function showGitHubDevicePageInline(github: ReturnType<typeof createGitHubIdentityView>) {
  return hasNativeBrowserBridge() && "userCode" in github.read().authorization;
}
