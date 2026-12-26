import { createHash } from "node:crypto";
import * as fetchRuntime from "openclaw/plugin-sdk/fetch-runtime";
import { describe, expect, it, vi } from "vitest";

const { guardedFetch } = vi.hoisted(() => ({
  guardedFetch: vi.fn(async () => ({
    response: new Response(JSON.stringify({ messages: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
    finalUrl: "https://gmail.googleapis.com/gmail/v1/users/me/messages",
    release: vi.fn(async () => undefined),
  })),
}));

// mock-isolation: Exercise Google request construction without performing external network calls.
vi.mock("openclaw/plugin-sdk/ssrf-runtime", () => ({ fetchWithSsrFGuard: guardedFetch }));

import {
  buildGmailAuthorizationUrl,
  buildGoogleOAuthTokenRequestBody,
  exchangeGoogleAuthorizationCode,
  gmailApiJson,
  guardedGoogleJson,
  withGuardedGoogleResponse,
} from "./oauth.js";
import { GMAIL_PERMISSION_SCOPES, GOOGLE_IDENTITY_SCOPES } from "./types.js";

describe("Gmail Desktop OAuth authorization URL", () => {
  it("uses the allocated loopback callback, PKCE, offline access, and requested scopes", () => {
    const verifier = "fixture-verifier";
    const redirectUri = "http://127.0.0.1:43197/oauth2/callback";
    const authorizationUrl = new URL(
      buildGmailAuthorizationUrl({
        clientId: "fixture.apps.googleusercontent.com",
        redirectUri,
        scopes: [
          ...GOOGLE_IDENTITY_SCOPES,
          ...GMAIL_PERMISSION_SCOPES.read,
          ...GMAIL_PERMISSION_SCOPES.send,
        ],
        state: "fixture-state",
        verifier,
      }),
    );

    expect(authorizationUrl.origin + authorizationUrl.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(authorizationUrl.searchParams.get("client_id")).toBe(
      "fixture.apps.googleusercontent.com",
    );
    expect(authorizationUrl.searchParams.get("redirect_uri")).toBe(redirectUri);
    expect(authorizationUrl.searchParams.get("access_type")).toBe("offline");
    expect(authorizationUrl.searchParams.get("prompt")).toBe("consent select_account");
    expect(authorizationUrl.searchParams.get("state")).toBe("fixture-state");
    expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorizationUrl.searchParams.get("code_challenge")).toBe(
      createHash("sha256").update(verifier).digest("base64url"),
    );
    expect(new Set(authorizationUrl.searchParams.get("scope")?.split(" "))).toEqual(
      new Set([
        ...GOOGLE_IDENTITY_SCOPES,
        ...GMAIL_PERMISSION_SCOPES.read,
        ...GMAIL_PERMISSION_SCOPES.send,
      ]),
    );
  });
});

it("sends Desktop OAuth client metadata for authorization-code and refresh exchanges", () => {
  expect(
    Object.fromEntries(
      buildGoogleOAuthTokenRequestBody({
        clientId: "fixture.apps.googleusercontent.com",
        clientSecret: "fixture-desktop-client-secret",
        code: "fixture-code",
        verifier: "fixture-verifier",
        redirectUri: "http://127.0.0.1:43197/oauth2/callback",
      }),
    ),
  ).toEqual({
    client_id: "fixture.apps.googleusercontent.com",
    client_secret: "fixture-desktop-client-secret",
    code: "fixture-code",
    code_verifier: "fixture-verifier",
    redirect_uri: "http://127.0.0.1:43197/oauth2/callback",
    grant_type: "authorization_code",
  });
  expect(
    Object.fromEntries(
      buildGoogleOAuthTokenRequestBody({
        clientId: "fixture.apps.googleusercontent.com",
        clientSecret: "fixture-desktop-client-secret",
        refreshToken: "fixture-refresh-token",
      }),
    ),
  ).toEqual({
    client_id: "fixture.apps.googleusercontent.com",
    client_secret: "fixture-desktop-client-secret",
    refresh_token: "fixture-refresh-token",
    grant_type: "refresh_token",
  });
});

it("uses the trusted environment proxy mode for fixed Google API endpoints", async () => {
  guardedFetch.mockClear();

  await gmailApiJson({
    accessToken: "synthetic-token",
    path: "users/me/messages",
    auditContext: "google-workspace.gmail.test",
  });

  expect(guardedFetch).toHaveBeenCalledWith(
    expect.objectContaining({
      url: "https://gmail.googleapis.com/gmail/v1/users/me/messages",
      mode: "trusted_env_proxy",
    }),
  );
});

it("reports neutral network diagnostics when a Google request times out", async () => {
  guardedFetch.mockRejectedValueOnce(
    Object.assign(new Error("request timed out"), { name: "TimeoutError" }),
  );

  await expect(
    gmailApiJson({
      accessToken: "synthetic-token",
      path: "users/me/messages",
      auditContext: "google-workspace.gmail.test",
    }),
  ).rejects.toThrow(
    "Ask Pepio could not connect to Google. Check your network, firewall, VPN, or proxy settings, then try again.",
  );
});

it("explains browser and app routing differences when the token exchange times out", async () => {
  guardedFetch.mockRejectedValueOnce(
    Object.assign(new Error("request timed out"), { name: "TimeoutError" }),
  );

  await expect(
    exchangeGoogleAuthorizationCode({
      clientId: "fixture.apps.googleusercontent.com",
      clientSecret: "fixture-desktop-client-secret",
      code: "fixture-code",
      verifier: "fixture-verifier",
      redirectUri: "http://127.0.0.1:43197/oauth2/callback",
    }),
  ).rejects.toThrow(
    "Google authorization opened successfully, but Ask Pepio could not finish connecting. Your browser and Ask Pepio may be using different network routes. Check whether your VPN, proxy, or firewall settings also apply to Ask Pepio, then try again.",
  );
});

it("explains a disabled Gmail API instead of hiding the Google 403 reason", async () => {
  guardedFetch.mockResolvedValueOnce({
    response: new Response(
      JSON.stringify({
        error: {
          code: 403,
          message: "Gmail API has not been used in project 123 before or it is disabled.",
          status: "PERMISSION_DENIED",
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.ErrorInfo",
              reason: "SERVICE_DISABLED",
              domain: "googleapis.com",
              metadata: { service: "gmail.googleapis.com" },
            },
          ],
        },
      }),
      { status: 403, headers: { "Content-Type": "application/json" } },
    ),
    finalUrl: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
    release: vi.fn(async () => undefined),
  });

  await expect(
    gmailApiJson({
      accessToken: "synthetic-token",
      path: "users/me/profile",
      auditContext: "google-workspace.gmail.profile",
    }),
  ).rejects.toThrow(
    "Gmail API is not enabled for the Google Cloud project used by Ask Pepio. Enable Gmail API in that project, then try again.",
  );
});

it("names the affected Workspace API when Google reports it disabled", async () => {
  guardedFetch.mockResolvedValueOnce({
    response: new Response(
      JSON.stringify({
        error: {
          code: 403,
          message: "Google Drive API has not been used in project 123 before or it is disabled.",
          status: "PERMISSION_DENIED",
          details: [{ reason: "SERVICE_DISABLED" }],
        },
      }),
      { status: 403, headers: { "Content-Type": "application/json" } },
    ),
    finalUrl: "https://www.googleapis.com/drive/v3/files",
    release: vi.fn(async () => undefined),
  });

  await expect(
    guardedGoogleJson({
      url: "https://www.googleapis.com/drive/v3/files",
      hostname: "www.googleapis.com",
      auditContext: "google-workspace.drive.files.list",
      serviceLabel: "Google Drive",
      init: { headers: { Authorization: "Bearer synthetic-token" } },
    }),
  ).rejects.toThrow(
    "Google Drive API is not enabled for the Google Cloud project used by Ask Pepio. Enable Google Drive API in that project, then try again.",
  );
});

it("keeps a guarded Google response open while a binary consumer reads it", async () => {
  const release = vi.fn(async () => undefined);
  guardedFetch.mockResolvedValueOnce({
    response: new Response("binary-content", { status: 200 }),
    finalUrl: "https://www.googleapis.com/drive/v3/files/file?alt=media",
    release,
  });

  await expect(
    withGuardedGoogleResponse(
      {
        url: "https://www.googleapis.com/drive/v3/files/file?alt=media",
        hostname: "www.googleapis.com",
        auditContext: "google-workspace.drive.files.download",
        init: { headers: { Authorization: "Bearer synthetic-token" } },
      },
      async (response) => await response.text(),
    ),
  ).resolves.toBe("binary-content");
  expect(release).toHaveBeenCalledOnce();
});

it("retries a reset through the configured system proxy with the same Google host policy", async () => {
  const proxy = vi
    .spyOn(fetchRuntime, "resolveSystemReadProxy")
    .mockResolvedValueOnce("http://127.0.0.1:8118");
  try {
    guardedFetch.mockClear().mockRejectedValueOnce(new Error("ECONNRESET"));
    await gmailApiJson({
      accessToken: "synthetic",
      path: "users/me/messages",
      auditContext: "google-workspace.gmail.test",
    });
    expect(guardedFetch).toHaveBeenCalledTimes(2);
    expect(guardedFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mode: "trusted_explicit_proxy",
        maxRedirects: 0,
        policy: { allowedHostnames: ["gmail.googleapis.com"] },
        dispatcherPolicy: expect.objectContaining({ proxyUrl: "http://127.0.0.1:8118" }),
      }),
    );
  } finally {
    proxy.mockRestore();
  }
});

it("routes Google token exchange through the system proxy once without replaying the code", async () => {
  const spy = vi
    .spyOn(fetchRuntime, "resolveSystemHttpsProxy")
    .mockResolvedValue("http://127.0.0.1:8118");
  try {
    guardedFetch.mockClear().mockRejectedValueOnce(new Error("ECONNRESET"));
    await expect(
      exchangeGoogleAuthorizationCode({
        clientId: "fixture.apps.googleusercontent.com",
        clientSecret: "fixture-desktop-client-secret",
        code: "fixture-code",
        verifier: "fixture-verifier",
        redirectUri: "http://127.0.0.1:43197/oauth2/callback",
      }),
    ).rejects.toThrow();
    expect(guardedFetch).toHaveBeenCalledTimes(1);
    expect(guardedFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "trusted_explicit_proxy",
        maxRedirects: 0,
        dispatcherPolicy: expect.objectContaining({ proxyUrl: "http://127.0.0.1:8118" }),
      }),
    );
  } finally {
    spy.mockRestore();
  }
});

it.each([
  [400, "invalid message ID"],
  [404, "message not found"],
  [401, "sign in again"],
] as const)("explains Gmail read failures (%s) without leaking payloads", async (status, hint) => {
  guardedFetch.mockResolvedValueOnce({
    response: new Response(JSON.stringify({ error: { message: "private body" } }), { status }),
    finalUrl: "https://gmail.googleapis.com/gmail/v1/users/me/messages/example",
    release: vi.fn(async () => undefined),
  });
  const request = gmailApiJson({
    accessToken: "fixture",
    path: "users/me/messages/example",
    auditContext: "google-workspace.gmail.read",
  });
  await expect(request).rejects.toThrow(hint);
  await expect(request).rejects.not.toThrow(/private body|fixture/);
});
