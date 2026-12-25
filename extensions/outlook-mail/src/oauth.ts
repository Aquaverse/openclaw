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
  deleteAllOutlookActionPolicies,
  deleteOutlookActionPolicies,
  ensureOutlookActionPolicies,
  getOutlookActionPolicies,
} from "./policy.js";
import {
  OUTLOOK_SCOPES,
  type OutlookAccountView,
  type OutlookCredential,
  type OutlookOAuthFlowView,
  type OutlookPermission,
} from "./types.js";

const AUTH_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
const TOKEN_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const PROFILE_URL =
  "https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName,displayName";
const CALLBACK_TIMEOUT_MS = 10 * 60_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const CREDENTIAL_NAMESPACE = "outlook-mail-oauth-account-v1";

type MicrosoftTokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
};

type MicrosoftProfile = {
  id?: string;
  mail?: string;
  userPrincipalName?: string;
  displayName?: string;
};

type PendingFlow = OutlookOAuthFlowView & { close?: () => Promise<void> };

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function credentialStore(api: OpenClawPluginApi) {
  return api.runtime.state.openKeyedStoreV2<OutlookCredential>({
    namespace: CREDENTIAL_NAMESPACE,
    maxEntries: 32,
    overflowPolicy: "reject-new",
  });
}

function accountKey(profileId: string): string {
  return createHash("sha256").update(profileId).digest("hex");
}

function codeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function normalizedScopes(scopes: readonly string[]): Set<string> {
  return new Set(scopes.map((scope) => scope.toLowerCase()));
}

function hasPermission(scopes: readonly string[], permission: OutlookPermission): boolean {
  const current = normalizedScopes(scopes);
  return OUTLOOK_SCOPES[permission].every((scope) => current.has(scope.toLowerCase()));
}

export function resolveOutlookClientId(api: OpenClawPluginApi): string {
  const configured = asRecord(api.pluginConfig).oauthClientId;
  const value =
    (typeof configured === "string" ? configured : undefined) ??
    process.env.ASK_PEPIO_OUTLOOK_OAUTH_CLIENT_ID;
  return value?.trim() ?? "";
}

export function projectOutlookAccount(
  credential: OutlookCredential,
  actionPolicies: OutlookAccountView["actionPolicies"],
): OutlookAccountView {
  return {
    accountId: credential.accountId,
    email: credential.email,
    ...(credential.displayName ? { displayName: credential.displayName } : {}),
    scopes: [...credential.scopes],
    connectedAt: credential.connectedAt,
    updatedAt: credential.updatedAt,
    permissions: {
      readWrite: hasPermission(credential.scopes, "readWrite"),
      send: hasPermission(credential.scopes, "send"),
    },
    actionPolicies,
  };
}

export async function listOutlookCredentials(api: OpenClawPluginApi) {
  return (await credentialStore(api).entries())
    .map((entry) => entry.value)
    .toSorted((a, b) => a.email.localeCompare(b.email));
}

export async function listOutlookAccounts(api: OpenClawPluginApi) {
  return await Promise.all(
    (await listOutlookCredentials(api)).map(async (credential) =>
      projectOutlookAccount(credential, await getOutlookActionPolicies(api, credential.accountId)),
    ),
  );
}

export async function deleteOutlookAccount(api: OpenClawPluginApi, accountId: string) {
  await deleteOutlookActionPolicies(api, accountId);
  await credentialStore(api).delete(accountId);
}

export async function deleteAllOutlookAccounts(api: OpenClawPluginApi) {
  await deleteAllOutlookActionPolicies(api);
  await credentialStore(api).clear();
}

export function buildOutlookAuthorizationUrl(params: {
  clientId: string;
  redirectUri: string;
  scopes: readonly string[];
  state: string;
  verifier: string;
}) {
  return `${AUTH_URL}?${new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    response_mode: "query",
    scope: params.scopes.join(" "),
    prompt: "select_account",
    code_challenge: codeChallenge(params.verifier),
    code_challenge_method: "S256",
    state: params.state,
  }).toString()}`;
}

async function guardedMicrosoftJson<T>(params: {
  url: string;
  hostname: string;
  auditContext: string;
  init: RequestInit;
}): Promise<T> {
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
    if (/timed? out|timeout|couldn't connect|failed to connect/iu.test(message)) {
      throw new Error(
        "Ask Pepio could not finish connecting to Microsoft. Check whether your VPN, proxy, firewall, or network settings also apply to Ask Pepio, then try again.",
        { cause: error },
      );
    }
    throw error;
  }
  const { response, release } = guarded;
  try {
    if (!response.ok) {
      const payload = await readProviderJsonResponse<unknown>(response, params.auditContext, {
        maxBytes: MAX_RESPONSE_BYTES,
      });
      const error = asRecord(asRecord(payload).error);
      const detail =
        typeof error.message === "string"
          ? error.message
          : typeof asRecord(payload).error_description === "string"
            ? String(asRecord(payload).error_description)
            : "";
      throw new Error(
        detail
          ? `${params.auditContext} failed (${response.status}): ${detail}`
          : `${params.auditContext} failed (${response.status})`,
      );
    }
    if (response.status === 204 || response.status === 202) {
      return {} as T;
    }
    return await readProviderJsonResponse<T>(response, params.auditContext, {
      maxBytes: MAX_RESPONSE_BYTES,
    });
  } finally {
    await release();
  }
}

async function exchangeAuthorizationCode(params: {
  clientId: string;
  code: string;
  verifier: string;
  redirectUri: string;
}) {
  return await guardedMicrosoftJson<MicrosoftTokenResponse>({
    url: TOKEN_URL,
    hostname: "login.microsoftonline.com",
    auditContext: "outlook-mail.oauth.token",
    init: {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        client_id: params.clientId,
        grant_type: "authorization_code",
        code: params.code,
        code_verifier: params.verifier,
        redirect_uri: params.redirectUri,
      }),
    },
  });
}

async function refreshAccessToken(clientId: string, credential: OutlookCredential) {
  const token = await guardedMicrosoftJson<MicrosoftTokenResponse>({
    url: TOKEN_URL,
    hostname: "login.microsoftonline.com",
    auditContext: "outlook-mail.oauth.refresh",
    init: {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        client_id: clientId,
        grant_type: "refresh_token",
        refresh_token: credential.refreshToken,
        scope: credential.scopes.join(" "),
      }),
    },
  });
  const accessToken = token.access_token?.trim();
  if (!accessToken) {
    throw new Error(
      "Microsoft OAuth refresh did not return an access token; reconnect Outlook Mail",
    );
  }
  const now = Date.now();
  return {
    ...credential,
    accessToken,
    refreshToken: token.refresh_token?.trim() || credential.refreshToken,
    expiresAt: now + Math.max(0, token.expires_in ?? 3600) * 1000,
    scopes: token.scope?.split(/\s+/u).filter(Boolean).toSorted() ?? credential.scopes,
    updatedAt: now,
  };
}

export async function selectOutlookCredential(api: OpenClawPluginApi, selector: unknown) {
  const credentials = await listOutlookCredentials(api);
  if (credentials.length === 0) {
    throw new Error(
      "No Outlook Mail account is connected. Connect Outlook Mail in Apps & connections.",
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
      throw new Error(`No connected Outlook Mail account matches ${JSON.stringify(selector)}`);
    }
    throw new Error(
      `Multiple Outlook Mail accounts are connected: ${matches.map((entry) => entry.email).join(", ")}. Choose an account email.`,
    );
  }
  return matches[0]!;
}

export async function resolveOutlookCredential(api: OpenClawPluginApi, selector: unknown) {
  const credential = await selectOutlookCredential(api, selector);
  if (credential.expiresAt > Date.now() + 60_000) {
    return credential;
  }
  const clientId = resolveOutlookClientId(api);
  if (!clientId) {
    throw new Error("Ask Pepio Outlook OAuth is not configured in this build");
  }
  const refreshed = await refreshAccessToken(clientId, credential);
  await credentialStore(api).register(refreshed.accountId, refreshed);
  return refreshed;
}

export function requireOutlookPermission(
  credential: OutlookCredential,
  permission: OutlookPermission,
) {
  if (hasPermission(credential.scopes, permission)) {
    return;
  }
  throw new Error(
    `The Outlook Mail account ${credential.email} is missing ${permission === "send" ? "send" : "read and write"} access. Open Apps & connections, manage Outlook Mail, and authorize the missing access.`,
  );
}

export async function outlookGraphJson<T>(params: {
  accessToken: string;
  path: string;
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  auditContext: string;
}) {
  const url = new URL(params.path, "https://graph.microsoft.com/v1.0/");
  if (url.origin !== "https://graph.microsoft.com") {
    throw new Error("Invalid Microsoft Graph path");
  }
  return await guardedMicrosoftJson<T>({
    url: url.toString(),
    hostname: "graph.microsoft.com",
    auditContext: params.auditContext,
    init: {
      method: params.method ?? "GET",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        Accept: "application/json",
        ...(params.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...params.headers,
      },
      ...(params.body === undefined ? {} : { body: JSON.stringify(params.body) }),
    },
  });
}

async function readProfile(accessToken: string) {
  return await guardedMicrosoftJson<MicrosoftProfile>({
    url: PROFILE_URL,
    hostname: "graph.microsoft.com",
    auditContext: "outlook-mail.profile",
    init: { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } },
  });
}

export function createOutlookOAuthOwner(api: OpenClawPluginApi) {
  const flows = new Map<string, PendingFlow>();
  const finishFlow = (flow: PendingFlow) => {
    flows.set(flow.flowId, flow);
    const timer = setTimeout(() => flows.delete(flow.flowId), CALLBACK_TIMEOUT_MS);
    timer.unref();
  };

  const begin = async (
    accountId?: string,
  ): Promise<{
    flowId: string;
    authorizationUrl: string;
    expiresAt: number;
  }> => {
    const clientId = resolveOutlookClientId(api);
    if (!clientId) {
      throw new Error("Ask Pepio Outlook OAuth is not configured in this build");
    }
    const flowId = randomUUID();
    const state = generateOAuthState();
    const verifier = randomBytes(48).toString("base64url");
    const server = await startProviderOAuthLoopbackCallbackServer({
      redirectUrl: "http://localhost:0",
      expectedState: state,
      timeoutMs: CALLBACK_TIMEOUT_MS,
      deferResponse: true,
      bindOnlyHostname: "localhost",
      resolveCorsOrigin: buildOAuthCallbackOriginResolver(["login.microsoftonline.com"]),
    });
    const expiresAt = Date.now() + CALLBACK_TIMEOUT_MS;
    flows.set(flowId, { flowId, state: "pending", close: server.close });
    const scopes = [
      ...OUTLOOK_SCOPES.identity,
      ...OUTLOOK_SCOPES.readWrite,
      ...OUTLOOK_SCOPES.send,
    ];
    const authorizationUrl = buildOutlookAuthorizationUrl({
      clientId,
      redirectUri: server.redirectUrl,
      scopes,
      state,
      verifier,
    });

    void (async () => {
      try {
        const callback = await server.waitForCallback();
        if (callback.type !== "authorization_code") {
          throw new Error(callback.errorDescription ?? callback.error);
        }
        const token = await exchangeAuthorizationCode({
          clientId,
          code: callback.code,
          verifier,
          redirectUri: server.redirectUrl,
        });
        const accessToken = token.access_token?.trim();
        const refreshToken = token.refresh_token?.trim();
        if (!accessToken || !refreshToken) {
          throw new Error("Microsoft OAuth did not return the tokens required for Outlook Mail");
        }
        const profile = await readProfile(accessToken);
        const profileId = profile.id?.trim();
        const email = (profile.mail || profile.userPrincipalName)?.trim().toLowerCase();
        if (!profileId || !email) {
          throw new Error("Microsoft did not return the Outlook Mail account identity");
        }
        const key = accountKey(profileId);
        if (accountId && accountId !== key) {
          throw new Error(
            "A different Microsoft account was selected. Return to Ask Pepio and choose the Outlook account you are updating.",
          );
        }
        const prior = await credentialStore(api).lookup(key);
        const now = Date.now();
        const credential: OutlookCredential = {
          accountId: key,
          email,
          ...(profile.displayName?.trim() ? { displayName: profile.displayName.trim() } : {}),
          accessToken,
          refreshToken,
          expiresAt: now + Math.max(0, token.expires_in ?? 3600) * 1000,
          scopes: (token.scope?.split(/\s+/u).filter(Boolean) ?? scopes).toSorted(),
          connectedAt: prior?.connectedAt ?? now,
          updatedAt: now,
        };
        await credentialStore(api).register(key, credential);
        const account = projectOutlookAccount(
          credential,
          await ensureOutlookActionPolicies(api, key),
        );
        finishFlow({ flowId, state: "connected", account });
        try {
          await server.complete({
            status: 200,
            service: "Outlook Mail",
          });
        } catch {
          // The credential is already authoritative if the browser closes early.
        }
      } catch (error) {
        if (flows.get(flowId)?.state === "cancelled") {
          return;
        }
        const message =
          error instanceof Error ? error.message : "Outlook Mail authorization failed";
        finishFlow({ flowId, state: "failed", error: message });
        try {
          await server.complete({
            status: 400,
            service: "Outlook Mail",
          });
        } catch {
          // The callback listener may already be closed.
        }
      }
    })();
    return { flowId, authorizationUrl, expiresAt };
  };

  return {
    begin,
    status(flowId: string): OutlookOAuthFlowView {
      return flows.get(flowId) ?? { flowId, state: "failed", error: "Authorization expired" };
    },
    async cancel(flowId: string) {
      const flow = flows.get(flowId);
      if (flow?.state === "pending") {
        flows.set(flowId, { flowId, state: "cancelled" });
        await flow.close?.();
      }
    },
  };
}
