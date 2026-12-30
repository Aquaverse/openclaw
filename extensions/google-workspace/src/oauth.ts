import { createHash, randomBytes, randomUUID } from "node:crypto";
import { resolveSystemHttpsProxy, resolveSystemReadProxy } from "openclaw/plugin-sdk/fetch-runtime";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import {
  buildOAuthCallbackOriginResolver,
  generateOAuthState,
  startProviderOAuthLoopbackCallbackServer,
} from "openclaw/plugin-sdk/provider-auth-runtime";
import { readProviderJsonResponse } from "openclaw/plugin-sdk/provider-http";
import { fetchWithSsrFGuard } from "openclaw/plugin-sdk/ssrf-runtime";
import {
  deleteAllGmailActionPolicies,
  deleteGmailActionPolicies,
  ensureGmailActionPolicies,
  getGmailActionPolicies,
} from "./policy.js";
import {
  GMAIL_PERMISSION_SCOPES,
  GOOGLE_IDENTITY_SCOPES,
  type GmailAccountView,
  type GmailCredential,
  type GmailPermission,
  type OAuthFlowView,
} from "./types.js";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const CALLBACK_TIMEOUT_MS = 10 * 60_000;
const TOKEN_MAX_BYTES = 256 * 1024;
const CREDENTIAL_NAMESPACE = "gmail-oauth-account-v1";

export type GoogleTokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
};

type GmailProfileResponse = { emailAddress?: string };

type PendingFlow = OAuthFlowView & { close?: () => Promise<void> };

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function googleApiFailureMessage(
  payload: unknown,
  status: number,
  auditContext: string,
  serviceLabel?: string,
): string {
  const error = asRecord(asRecord(payload).error);
  const message = typeof error.message === "string" ? error.message : "";
  const reasons = Array.isArray(error.details)
    ? error.details
        .map((detail) => asRecord(detail).reason)
        .filter((reason): reason is string => typeof reason === "string")
    : [];
  if (
    reasons.includes("SERVICE_DISABLED") ||
    /gmail api.*(?:has not been used|disabled)/iu.test(message)
  ) {
    const apiLabel = serviceLabel ? `${serviceLabel} API` : "Google API";
    return `${apiLabel} is not enabled for the Google Cloud project used by Ask Pepio. Enable ${apiLabel} in that project, then try again.`;
  }
  if (auditContext === "google-workspace.gmail.read") {
    if (status === 400) {
      return "Gmail rejected the request (400). Check for an invalid message ID and use the ID returned by gmail_search for this account.";
    }
    if (status === 404) {
      return "Gmail message not found (404). Check the selected account and search again.";
    }
    if (status === 401) {
      return "Gmail authentication failed (401). Please sign in again.";
    }
  }
  if (status === 403 && serviceLabel === "Gmail") {
    return "Google denied Gmail access (403). Verify that Gmail API is enabled in the OAuth client's Google Cloud project and that the selected account has Gmail enabled, then try again.";
  }
  if (status === 403 && serviceLabel) {
    return `Google denied ${serviceLabel} access (403). Verify that the ${serviceLabel} API is enabled in the OAuth client's Google Cloud project and that the selected account can use it, then try again.`;
  }
  return `${auditContext} failed (${status})`;
}

export function resolveGoogleWorkspaceClientId(api: OpenClawPluginApi): string {
  const configured = asRecord(api.pluginConfig).oauthClientId;
  const value =
    (typeof configured === "string" ? configured : undefined) ??
    process.env.ASK_PEPIO_GMAIL_OAUTH_CLIENT_ID;
  return value?.trim() ?? "";
}

export function resolveGoogleWorkspaceClientSecret(api: OpenClawPluginApi): string {
  const configured = asRecord(api.pluginConfig).oauthClientSecret;
  const value =
    (typeof configured === "string" ? configured : undefined) ??
    process.env.ASK_PEPIO_GMAIL_OAUTH_CLIENT_SECRET;
  return value?.trim() ?? "";
}

function credentialStore(api: OpenClawPluginApi) {
  return api.runtime.state.openKeyedStoreV2<GmailCredential>({
    namespace: CREDENTIAL_NAMESPACE,
    maxEntries: 32,
    overflowPolicy: "reject-new",
  });
}

function permissionScopes(permissions: readonly GmailPermission[]): string[] {
  return permissions.flatMap((permission) => [...GMAIL_PERMISSION_SCOPES[permission]]);
}

export function projectGmailAccount(
  credential: GmailCredential,
  actionPolicies: GmailAccountView["actionPolicies"],
): GmailAccountView {
  const scopes = new Set(credential.scopes);
  return {
    ...(credential.refreshFailed ? { refreshFailed: true } : {}),
    accountId: credential.accountId,
    email: credential.email,
    scopes: [...credential.scopes],
    connectedAt: credential.connectedAt,
    updatedAt: credential.updatedAt,
    permissions: {
      read: GMAIL_PERMISSION_SCOPES.read.every((scope) => scopes.has(scope)),
      send: GMAIL_PERMISSION_SCOPES.send.every((scope) => scopes.has(scope)),
      manage: GMAIL_PERMISSION_SCOPES.manage.every((scope) => scopes.has(scope)),
      import: GMAIL_PERMISSION_SCOPES.import.every((scope) => scopes.has(scope)),
    },
    actionPolicies,
  };
}

export async function listGmailCredentials(api: OpenClawPluginApi): Promise<GmailCredential[]> {
  return (await credentialStore(api).entries())
    .map((entry) => entry.value)
    .toSorted((a, b) => a.email.localeCompare(b.email));
}

export async function listGmailAccounts(api: OpenClawPluginApi): Promise<GmailAccountView[]> {
  return await Promise.all(
    (await listGmailCredentials(api)).map(async (credential) =>
      projectGmailAccount(credential, await getGmailActionPolicies(api, credential.accountId)),
    ),
  );
}

export async function deleteGmailAccount(api: OpenClawPluginApi, accountId: string): Promise<void> {
  await deleteGmailActionPolicies(api, accountId);
  await credentialStore(api).delete(accountId);
}

export async function deleteAllGmailAccounts(api: OpenClawPluginApi): Promise<void> {
  await deleteAllGmailActionPolicies(api);
  await credentialStore(api).clear();
}

function accountKey(email: string): string {
  return createHash("sha256").update(email.toLowerCase()).digest("hex");
}

function codeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

// Google may include account details in error_description. Preserve the actionable code.
export function googleCallbackFailure(callback: { error: string; errorDescription?: string }) {
  switch (callback.error) {
    case "access_denied":
    case "org_internal":
    case "admin_policy_enforced":
    case "restricted_client":
      return callback.error;
    default:
      return callback.errorDescription ?? callback.error;
  }
}

export function buildGoogleAuthorizationUrl(params: {
  clientId: string;
  redirectUri: string;
  scopes: readonly string[];
  state: string;
  verifier: string;
}): string {
  return `${AUTH_URL}?${new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    scope: params.scopes.join(" "),
    access_type: "offline",
    prompt: "consent select_account",
    include_granted_scopes: "true",
    code_challenge: codeChallenge(params.verifier),
    code_challenge_method: "S256",
    state: params.state,
  }).toString()}`;
}

export const buildGmailAuthorizationUrl = buildGoogleAuthorizationUrl;

export function buildGoogleOAuthTokenRequestBody(params: {
  clientId: string;
  clientSecret: string;
  code?: string;
  verifier?: string;
  redirectUri?: string;
  refreshToken?: string;
}): URLSearchParams {
  const body = new URLSearchParams({
    client_id: params.clientId,
    client_secret: params.clientSecret,
    grant_type: params.refreshToken ? "refresh_token" : "authorization_code",
  });
  if (params.refreshToken) {
    body.set("refresh_token", params.refreshToken);
  } else {
    body.set("code", params.code ?? "");
    body.set("code_verifier", params.verifier ?? "");
    body.set("redirect_uri", params.redirectUri ?? "");
  }
  return body;
}

type GuardedGoogleRequest = {
  url: string;
  hostname: string;
  auditContext: string;
  init: RequestInit;
  serviceLabel?: string;
};

export async function withGuardedGoogleResponse<T>(
  params: GuardedGoogleRequest,
  consume: (response: Response) => Promise<T>,
): Promise<T> {
  let guarded: Awaited<ReturnType<typeof fetchWithSsrFGuard>>;
  try {
    const request = {
      url: params.url,
      init: params.init,
      policy: { allowedHostnames: [params.hostname] },
      auditContext: params.auditContext,
      timeoutMs: 30_000,
    };
    const viaProxy = (proxyUrl: string) =>
      fetchWithSsrFGuard({
        ...request,
        mode: "trusted_explicit_proxy",
        dispatcherPolicy: { mode: "explicit-proxy", proxyUrl, allowPrivateProxy: true },
        maxRedirects: 0,
      });
    // Authorization codes and rotating refresh tokens cannot be replayed after an ambiguous reset.
    const tokenExchange = params.url === TOKEN_URL;
    const proxy = tokenExchange
      ? await resolveSystemHttpsProxy(params.url, params.init.signal)
      : undefined;
    try {
      guarded = await (proxy
        ? viaProxy(proxy)
        : fetchWithSsrFGuard({
            ...request,
            mode: "trusted_env_proxy",
            ...(tokenExchange ? { maxRedirects: 0 } : {}),
          }));
    } catch (error) {
      const retryProxy = tokenExchange
        ? undefined
        : await resolveSystemReadProxy(error, params.url, params.init);
      if (!retryProxy) {
        throw error;
      }
      guarded = await viaProxy(retryProxy);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      error instanceof Error &&
      (error.name === "TimeoutError" || /timed? out|timeout/iu.test(message))
    ) {
      const userMessage =
        params.auditContext === "google-workspace.oauth.token"
          ? "Google authorization opened successfully, but Ask Pepio could not finish connecting. Your browser and Ask Pepio may be using different network routes. Check whether your VPN, proxy, or firewall settings also apply to Ask Pepio, then try again."
          : "Ask Pepio could not connect to Google. Check your network, firewall, VPN, or proxy settings, then try again.";
      throw new Error(userMessage, { cause: error });
    }
    throw error;
  }
  const { response, release } = guarded;
  try {
    if (!response.ok) {
      const payload = await readProviderJsonResponse<unknown>(response, params.auditContext, {
        maxBytes: TOKEN_MAX_BYTES,
      });
      throw new Error(
        googleApiFailureMessage(payload, response.status, params.auditContext, params.serviceLabel),
      );
    }
    return await consume(response);
  } finally {
    await release();
  }
}

export async function guardedGoogleJson<T>(
  params: GuardedGoogleRequest & { maxBytes?: number },
): Promise<T> {
  return await withGuardedGoogleResponse(params, async (response) => {
    if (response.status === 204) {
      return {} as T;
    }
    return await readProviderJsonResponse<T>(response, params.auditContext, {
      maxBytes: params.maxBytes ?? TOKEN_MAX_BYTES,
    });
  });
}

export async function exchangeGoogleAuthorizationCode(params: {
  clientId: string;
  clientSecret: string;
  code: string;
  verifier: string;
  redirectUri: string;
}): Promise<GoogleTokenResponse> {
  return await guardedGoogleJson<GoogleTokenResponse>({
    url: TOKEN_URL,
    hostname: "oauth2.googleapis.com",
    auditContext: "google-workspace.oauth.token",
    init: {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: buildGoogleOAuthTokenRequestBody({
        clientId: params.clientId,
        clientSecret: params.clientSecret,
        code: params.code,
        verifier: params.verifier,
        redirectUri: params.redirectUri,
      }),
    },
  });
}

export async function refreshGoogleAccessToken<
  T extends {
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
    scopes: string[];
    updatedAt: number;
  },
>(clientId: string, clientSecret: string, credential: T, reconnectLabel = "Gmail"): Promise<T> {
  const token = await guardedGoogleJson<GoogleTokenResponse>({
    url: TOKEN_URL,
    hostname: "oauth2.googleapis.com",
    auditContext: "google-workspace.oauth.refresh",
    init: {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: buildGoogleOAuthTokenRequestBody({
        clientId,
        clientSecret,
        refreshToken: credential.refreshToken,
      }),
    },
  });
  const accessToken = token.access_token?.trim();
  if (!accessToken) {
    throw new Error(
      `Google OAuth refresh did not return an access token; reconnect ${reconnectLabel}`,
    );
  }
  const now = Date.now();
  // SAFETY: spreading `credential` preserves every caller-specific field while replacing only the
  // refreshable OAuth fields declared by the generic constraint.
  return {
    ...credential,
    accessToken,
    refreshToken: token.refresh_token?.trim() || credential.refreshToken,
    expiresAt: now + Math.max(0, token.expires_in ?? 3600) * 1000,
    scopes: token.scope?.split(/\s+/u).filter(Boolean).toSorted() ?? credential.scopes,
    updatedAt: now,
  } as T;
}

export class GmailSelectionError extends Error {}

export async function selectGmailCredential(
  api: OpenClawPluginApi,
  selector: unknown,
): Promise<GmailCredential> {
  const credentials = await listGmailCredentials(api);
  if (credentials.length === 0) {
    throw new GmailSelectionError(
      "No Gmail account is connected. Connect Gmail in Apps & connections.",
    );
  }
  const query = typeof selector === "string" ? selector.trim().toLowerCase() : "";
  const matches = query
    ? credentials.filter(
        (credential) => credential.accountId === query || credential.email.toLowerCase() === query,
      )
    : credentials;
  if (matches.length !== 1) {
    if (matches.length === 0) {
      throw new GmailSelectionError(
        "This account is not connected to Gmail. Choose a connected Gmail account or connect it in Apps & connections.",
      );
    }
    throw new GmailSelectionError(
      "Multiple Gmail accounts are connected. Use gmail_accounts to choose an account email.",
    );
  }
  return matches[0]!;
}

export async function resolveGmailCredential(
  api: OpenClawPluginApi,
  selector: unknown,
): Promise<GmailCredential> {
  const credential = await selectGmailCredential(api, selector);
  if (credential.expiresAt > Date.now() + 60_000) {
    return credential;
  }
  const clientId = resolveGoogleWorkspaceClientId(api);
  const clientSecret = resolveGoogleWorkspaceClientSecret(api);
  if (!clientId || !clientSecret) {
    throw new Error("Ask Pepio Gmail OAuth is not configured in this build");
  }
  const store = credentialStore(api);
  const { value: current, comparison } = await store.observe(credential.accountId);
  if (!current || current.email !== credential.email) {
    throw new Error("Gmail connection changed. Check Apps & connections before retrying.");
  }
  if (current.expiresAt > Date.now() + 60_000) {
    return current;
  }
  let refreshed: GmailCredential;
  try {
    refreshed = await refreshGoogleAccessToken(clientId, clientSecret, current);
  } catch (error) {
    if (!current.refreshFailed) {
      await store.compareAndApply(credential.accountId, comparison, {
        operation: "update",
        action: "set",
        value: { ...current, refreshFailed: true },
      });
    }
    throw error;
  }
  delete refreshed.refreshFailed;
  const saved = await store.compareAndApply(credential.accountId, comparison, {
    operation: "update",
    action: "set",
    value: refreshed,
  });
  if (saved.status === "conflict") {
    const latest = saved.current.value;
    if (latest && latest.email === credential.email && latest.expiresAt > Date.now() + 60_000) {
      return latest;
    }
    throw new Error("Gmail connection changed. Check Apps & connections before retrying.");
  }
  return refreshed;
}

export async function gmailApiJson<T>(params: {
  accessToken: string;
  path: string;
  method?: "GET" | "POST" | "PUT";
  body?: unknown;
  auditContext: string;
}): Promise<T> {
  const url = new URL(params.path, "https://gmail.googleapis.com/gmail/v1/");
  if (url.origin !== "https://gmail.googleapis.com") {
    throw new Error("Invalid Gmail API path");
  }
  return await guardedGoogleJson<T>({
    url: url.toString(),
    hostname: "gmail.googleapis.com",
    auditContext: params.auditContext,
    serviceLabel: "Gmail",
    init: {
      method: params.method ?? "GET",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        Accept: "application/json",
        ...(params.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(params.body === undefined ? {} : { body: JSON.stringify(params.body) }),
    },
  });
}

async function readProfile(accessToken: string): Promise<GmailProfileResponse> {
  return await guardedGoogleJson<GmailProfileResponse>({
    url: PROFILE_URL,
    hostname: "gmail.googleapis.com",
    auditContext: "google-workspace.gmail.profile",
    serviceLabel: "Gmail",
    init: { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } },
  });
}

export async function readGoogleUserInfo(
  accessToken: string,
): Promise<{ email?: string; email_verified?: boolean }> {
  return await guardedGoogleJson<{ email?: string; email_verified?: boolean }>({
    url: USERINFO_URL,
    hostname: "openidconnect.googleapis.com",
    auditContext: "google-workspace.oauth.userinfo",
    init: { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } },
  });
}

export function createGmailOAuthOwner(api: OpenClawPluginApi) {
  const flows = new Map<string, PendingFlow>();
  const finishFlow = (flow: PendingFlow) => {
    flows.set(flow.flowId, flow);
    const timer = setTimeout(() => flows.delete(flow.flowId), CALLBACK_TIMEOUT_MS);
    timer.unref();
  };

  const begin = async (params: {
    permissions?: GmailPermission[];
    accountId?: string;
  }): Promise<{ flowId: string; authorizationUrl: string; expiresAt: number }> => {
    const clientId = resolveGoogleWorkspaceClientId(api);
    const clientSecret = resolveGoogleWorkspaceClientSecret(api);
    if (!clientId || !clientSecret) {
      throw new Error("Ask Pepio Gmail OAuth is not configured in this build");
    }
    const requestedPermissions: readonly GmailPermission[] = params.permissions?.length
      ? params.permissions
      : ["read"];
    const store = credentialStore(api);
    const selected = params.accountId ? await store.observe(params.accountId) : undefined;
    const existing = selected?.value;
    if (params.accountId && !existing) {
      throw new Error("Gmail connection changed. Check Apps & connections before retrying.");
    }
    const scopes = new Set<string>([
      ...GOOGLE_IDENTITY_SCOPES,
      ...permissionScopes(requestedPermissions),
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
          throw new Error(googleCallbackFailure(callback));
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
        const profile = await readProfile(accessToken);
        const email = profile.emailAddress?.trim().toLowerCase();
        if (!email) {
          throw new Error("Google did not return the Gmail account address");
        }
        const key = accountKey(email);
        if (params.accountId && params.accountId !== key) {
          throw new Error(
            "A different Google account was selected. Return to Ask Pepio and choose the account you are updating.",
          );
        }
        const { value: prior, comparison } = selected ?? (await store.observe(key));
        const refreshToken = token.refresh_token?.trim() || prior?.refreshToken;
        if (!refreshToken) {
          throw new Error("Google did not return a refresh token; reconnect the Gmail account");
        }
        const now = Date.now();
        const grantedScopes = (
          token.scope?.split(/\s+/u).filter(Boolean) ?? [...scopes]
        ).toSorted();
        const credential: GmailCredential = {
          accountId: key,
          email,
          accessToken,
          refreshToken,
          expiresAt: now + Math.max(0, token.expires_in ?? 3600) * 1000,
          scopes: grantedScopes,
          connectedAt: prior?.connectedAt ?? now,
          updatedAt: now,
        };
        if (flows.get(flowId)?.state !== "pending") {
          return;
        }
        const saved = await store.compareAndApply(key, comparison, {
          operation: "update",
          action: "set",
          value: credential,
        });
        if (saved.status === "conflict") {
          throw new Error("Gmail connection changed. Check Apps & connections before retrying.");
        }
        const actionPolicies = await ensureGmailActionPolicies(api, key);
        const account = projectGmailAccount(credential, actionPolicies);
        finishFlow({ flowId, state: "connected", account });
        try {
          await server.complete({
            status: 200,
            service: "Gmail",
          });
        } catch {
          // The browser may close after redirect; the stored credential is already authoritative.
        }
      } catch (error) {
        if (flows.get(flowId)?.state === "cancelled") {
          return;
        }
        const message = error instanceof Error ? error.message : "Gmail authorization failed";
        finishFlow({
          flowId,
          state: "failed",
          error: message,
        });
        try {
          await server.complete({
            status: 400,
            service: "Gmail",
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
    status(flowId: string): OAuthFlowView {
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
