import { randomBytes, randomUUID } from "node:crypto";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import {
  buildOAuthCallbackOriginResolver,
  generateOAuthState,
  startProviderOAuthLoopbackCallbackServer,
} from "openclaw/plugin-sdk/provider-auth-runtime";
import {
  buildGoogleAuthorizationUrl,
  exchangeGoogleAuthorizationCode,
  readGoogleUserInfo,
  refreshGoogleAccessToken,
  resolveGoogleWorkspaceClientId,
  resolveGoogleWorkspaceClientSecret,
} from "./oauth.js";
import {
  GOOGLE_IDENTITY_SCOPES,
  GOOGLE_WORKSPACE_SERVICE_SCOPES,
  type GoogleWorkspaceConnectionView,
  type GoogleWorkspaceCredential,
  type GoogleWorkspaceOAuthFlowView,
  type GoogleWorkspaceService,
} from "./types.js";
import {
  deleteWorkspaceActionPolicies,
  ensureWorkspaceActionPolicies,
  getWorkspaceActionPolicies,
} from "./workspace-policy.js";

const CALLBACK_TIMEOUT_MS = 10 * 60_000;
const PRIMARY_KEY = "primary";

type PendingFlow = GoogleWorkspaceOAuthFlowView & { close?: () => Promise<void> };

function serviceLabel(service: GoogleWorkspaceService): string {
  return service === "drive"
    ? "Google Drive"
    : service === "sheets"
      ? "Google Sheets"
      : "Google Docs";
}

function credentialStore(api: OpenClawPluginApi, service: GoogleWorkspaceService) {
  return api.runtime.state.openKeyedStoreV2<GoogleWorkspaceCredential>({
    namespace: `google-workspace-${service}-oauth-account-v1`,
    maxEntries: 1,
    overflowPolicy: "reject-new",
  });
}

export async function getWorkspaceCredential(
  api: OpenClawPluginApi,
  service: GoogleWorkspaceService,
): Promise<GoogleWorkspaceCredential | undefined> {
  return await credentialStore(api, service).lookup(PRIMARY_KEY);
}

function hasRequiredScope(credential: GoogleWorkspaceCredential): boolean {
  const scopes = new Set(credential.scopes);
  return GOOGLE_WORKSPACE_SERVICE_SCOPES[credential.service].every((scope) => scopes.has(scope));
}

async function projectConnection(
  api: OpenClawPluginApi,
  credential: GoogleWorkspaceCredential,
): Promise<GoogleWorkspaceConnectionView> {
  return {
    service: credential.service,
    email: credential.email,
    scopes: [...credential.scopes],
    connectedAt: credential.connectedAt,
    updatedAt: credential.updatedAt,
    googleAuthorized: hasRequiredScope(credential),
    actionPolicies: await getWorkspaceActionPolicies(api, credential.service),
  };
}

export async function getWorkspaceConnection(
  api: OpenClawPluginApi,
  service: GoogleWorkspaceService,
): Promise<GoogleWorkspaceConnectionView | undefined> {
  const credential = await getWorkspaceCredential(api, service);
  return credential ? await projectConnection(api, credential) : undefined;
}

export async function disconnectWorkspaceService(
  api: OpenClawPluginApi,
  service: GoogleWorkspaceService,
): Promise<void> {
  await deleteWorkspaceActionPolicies(api, service);
  await credentialStore(api, service).clear();
}

export async function resolveWorkspaceCredential(
  api: OpenClawPluginApi,
  service: GoogleWorkspaceService,
): Promise<GoogleWorkspaceCredential> {
  const credential = await getWorkspaceCredential(api, service);
  if (!credential) {
    throw new Error(`${serviceLabel(service)} is not connected. Connect it in Apps & connections.`);
  }
  if (credential.expiresAt > Date.now() + 60_000) {
    return credential;
  }
  const clientId = resolveGoogleWorkspaceClientId(api);
  const clientSecret = resolveGoogleWorkspaceClientSecret(api);
  if (!clientId || !clientSecret) {
    throw new Error("Ask Pepio Google OAuth is not configured in this build");
  }
  const refreshed = await refreshGoogleAccessToken(
    clientId,
    clientSecret,
    credential,
    serviceLabel(service),
  );
  await credentialStore(api, service).register(PRIMARY_KEY, refreshed);
  return refreshed;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => {
    if (character === "&") {
      return "&amp;";
    }
    if (character === "<") {
      return "&lt;";
    }
    if (character === ">") {
      return "&gt;";
    }
    if (character === '"') {
      return "&quot;";
    }
    return "&#39;";
  });
}

export function createWorkspaceOAuthOwner(api: OpenClawPluginApi) {
  const flows = new Map<string, PendingFlow>();
  const finishFlow = (flow: PendingFlow) => {
    flows.set(flow.flowId, flow);
    const timer = setTimeout(() => flows.delete(flow.flowId), CALLBACK_TIMEOUT_MS);
    timer.unref();
  };

  const begin = async (
    service: GoogleWorkspaceService,
  ): Promise<{ flowId: string; authorizationUrl: string; expiresAt: number }> => {
    const clientId = resolveGoogleWorkspaceClientId(api);
    const clientSecret = resolveGoogleWorkspaceClientSecret(api);
    if (!clientId || !clientSecret) {
      throw new Error("Ask Pepio Google OAuth is not configured in this build");
    }
    const existing = await getWorkspaceCredential(api, service);
    const scopes = new Set([
      ...GOOGLE_IDENTITY_SCOPES,
      ...GOOGLE_WORKSPACE_SERVICE_SCOPES[service],
      ...(existing?.scopes ?? []),
    ]);
    const flowId = randomUUID();
    const state = generateOAuthState();
    const verifier = randomBytes(48).toString("base64url");
    const server = await startProviderOAuthLoopbackCallbackServer({
      redirectUrl: "http://127.0.0.1:0/oauth2/callback",
      expectedState: state,
      timeoutMs: CALLBACK_TIMEOUT_MS,
      deferResponse: true,
      bindOnlyHostname: "127.0.0.1",
      resolveCorsOrigin: buildOAuthCallbackOriginResolver(["accounts.google.com"]),
    });
    const expiresAt = Date.now() + CALLBACK_TIMEOUT_MS;
    flows.set(flowId, { flowId, state: "pending", close: server.close });
    const authorizationUrl = buildGoogleAuthorizationUrl({
      clientId,
      redirectUri: server.redirectUrl,
      scopes: [...scopes],
      state,
      verifier,
    });

    void (async () => {
      try {
        const callback = await server.waitForCallback();
        if (callback.type !== "authorization_code") {
          throw new Error(callback.errorDescription ?? callback.error);
        }
        const token = await exchangeGoogleAuthorizationCode({
          clientId,
          clientSecret,
          code: callback.code,
          verifier,
          redirectUri: server.redirectUrl,
        });
        const accessToken = token.access_token?.trim();
        if (!accessToken) {
          throw new Error("Google OAuth did not return an access token");
        }
        const identity = await readGoogleUserInfo(accessToken);
        const email = identity.email?.trim().toLowerCase();
        if (!email || identity.email_verified === false) {
          throw new Error("Google did not return a verified account email address");
        }
        const sameAccount = existing?.email === email;
        const refreshToken =
          token.refresh_token?.trim() || (sameAccount ? existing.refreshToken : undefined);
        if (!refreshToken) {
          throw new Error(
            `Google did not return a refresh token; reconnect ${serviceLabel(service)}`,
          );
        }
        const now = Date.now();
        const credential: GoogleWorkspaceCredential = {
          service,
          email,
          accessToken,
          refreshToken,
          expiresAt: now + Math.max(0, token.expires_in ?? 3600) * 1000,
          scopes: (token.scope?.split(/\s+/u).filter(Boolean) ?? [...scopes]).toSorted(),
          connectedAt: sameAccount ? existing.connectedAt : now,
          updatedAt: now,
        };
        if (existing && !sameAccount) {
          await deleteWorkspaceActionPolicies(api, service);
        }
        await credentialStore(api, service).register(PRIMARY_KEY, credential);
        await ensureWorkspaceActionPolicies(api, service);
        const connection = await projectConnection(api, credential);
        finishFlow({ flowId, state: "connected", connection });
        try {
          await server.complete({
            status: 200,
            body: `<!doctype html><meta charset=utf-8><title>Ask Pepio</title><h1>${serviceLabel(service)} connected</h1><p>You can close this window and return to Ask Pepio.</p>`,
            contentType: "text/html; charset=utf-8",
          });
        } catch {
          // The browser may close after redirect; the stored credential is already authoritative.
        }
      } catch (error) {
        if (flows.get(flowId)?.state === "cancelled") {
          return;
        }
        const message =
          error instanceof Error ? error.message : `${serviceLabel(service)} authorization failed`;
        finishFlow({ flowId, state: "failed", error: message });
        try {
          await server.complete({
            status: 400,
            body: `<!doctype html><meta charset=utf-8><title>Ask Pepio</title><h1>${serviceLabel(service)} connection failed</h1><p>${escapeHtml(message)}</p><p>Return to Ask Pepio and try again.</p>`,
            contentType: "text/html; charset=utf-8",
          });
        } catch {
          // The callback listener may already be closed after timeout or cancellation.
        }
      }
    })();
    return { flowId, authorizationUrl, expiresAt };
  };

  return {
    begin,
    status(flowId: string): GoogleWorkspaceOAuthFlowView {
      return flows.get(flowId) ?? { flowId, state: "failed", error: "Authorization expired" };
    },
    async cancel(flowId: string): Promise<void> {
      const flow = flows.get(flowId);
      if (flow?.state === "pending") {
        await flow.close?.();
        finishFlow({ flowId, state: "cancelled" });
      }
    },
  };
}
