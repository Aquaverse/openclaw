import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isRecord } from "@openclaw/normalization-core/record-coerce";

export function readBrowserOwner(record: string) {
  const fields = record.trim().split("\n");
  const [id = "", secret = "", email = "", accountOrigin] = fields;
  if (!/^[0-9a-f-]{36}$/.test(id) || !/^[0-9a-f]{64}$/.test(secret)) {
    return null;
  }
  // DesktopAccount appends purpose-specific grants after the account service URL.
  const privacyProof = fields[6];
  const [proof, instance, language] = fields.slice(8);
  const reporting =
    proof &&
    /^[0-9a-f]{64}$/.test(proof) &&
    instance &&
    /^[0-9a-f-]{36}$/.test(instance) &&
    (language === "zh-CN" || language === "en")
      ? { proof, instance, language }
      : undefined;
  return { id, secret, email, accountOrigin, privacyProof, reporting };
}

export function browserSessionProof(
  refreshToken: string,
  purpose: "share" | "models" | "privacy" | "directory",
) {
  const digest = createHash("sha256")
    .update(Buffer.from([255]))
    .update("browser\0")
    .update(refreshToken)
    .digest();
  return createHash("sha256").update(`askpepio-${purpose}-v1:`).update(digest).digest("hex");
}

export type BrowserSession = {
  ap_user_id: string;
  access_expires_at: number | null;
  refresh_expires_at: number | null;
  access_refresh_left_days: number;
  browser_refresh_token: string;
};

export function readBrowserSession(value: unknown): BrowserSession | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const {
    ap_user_id,
    access_expires_at,
    refresh_expires_at,
    access_refresh_left_days,
    browser_refresh_token,
  } = value;
  if (
    typeof ap_user_id !== "string" ||
    typeof browser_refresh_token !== "string" ||
    !browser_refresh_token ||
    typeof access_refresh_left_days !== "number" ||
    !Number.isSafeInteger(access_refresh_left_days) ||
    !(
      access_expires_at === null ||
      (typeof access_expires_at === "number" && Number.isFinite(access_expires_at))
    ) ||
    !(
      refresh_expires_at === null ||
      (typeof refresh_expires_at === "number" && Number.isFinite(refresh_expires_at))
    )
  ) {
    return undefined;
  }
  return {
    ap_user_id,
    access_expires_at,
    refresh_expires_at,
    access_refresh_left_days,
    browser_refresh_token,
  };
}

export function unexpired(expiry: number | null) {
  return expiry === null || expiry * 1000 > Date.now();
}

export function cookieName(req: IncomingMessage) {
  return "askpepio_browser_" + req.socket.localPort;
}

export function browserSignature(secret: string, origin: string, value: string) {
  return createHmac("sha256", secret)
    .update(origin + "\n" + value)
    .digest("hex");
}

export function matchesBrowserSignature(received: string, expected: string) {
  return (
    /^[a-f0-9]{64}$/.test(received) && timingSafeEqual(Buffer.from(received), Buffer.from(expected))
  );
}

export function issueDesktopBridgeCookie(
  req: IncomingMessage,
  res: ServerResponse,
  origin: string,
  secret: string | undefined,
  purpose: "desktop" | "desktop-renew",
) {
  const proof = req.headers["x-askpepio-desktop"];
  if (
    !secret ||
    typeof proof !== "string" ||
    !/^\d{10}\.[a-f0-9]{64}$/.test(proof) ||
    Math.abs(Date.now() / 1000 - Number(proof.slice(0, 10))) >= 30 ||
    !matchesBrowserSignature(
      proof.slice(11),
      browserSignature(secret, origin, purpose + ":" + proof.slice(0, 10)),
    )
  ) {
    return false;
  }
  // Older Mac builds sign only the timestamp. Keep their bounded grant
  // during upgrades, but never downgrade a malformed account attestation.
  const access = req.headers["x-askpepio-desktop-access"];
  let expiry: string;
  if (access === undefined) {
    expiry = String(Date.now() + 8 * 3600_000);
  } else {
    if (typeof access !== "string") {
      return false;
    }
    const separator = access.indexOf(".");
    expiry = access.slice(0, separator);
    if (
      separator < 1 ||
      (expiry !== "session" && (!/^\d{1,15}$/.test(expiry) || Number(expiry) <= Date.now())) ||
      !matchesBrowserSignature(
        access.slice(separator + 1),
        browserSignature(secret, origin, purpose + ":" + proof.slice(0, 10) + ":" + expiry),
      )
    ) {
      return false;
    }
  }
  res.setHeader(
    "Set-Cookie",
    cookieName(req) +
      "=" +
      expiry +
      "." +
      browserSignature(secret, origin, expiry) +
      "; HttpOnly; SameSite=Strict; Path=/" +
      (origin.startsWith("https:") ? "; Secure" : ""),
  );
  return true;
}

export function writeBrowserSession(
  req: IncomingMessage,
  res: ServerResponse,
  origin: string,
  grant: BrowserSession,
  sign: (value: string) => string,
) {
  const body = "v2." + Buffer.from(JSON.stringify(grant)).toString("base64url");
  const expiry =
    grant.access_expires_at === null
      ? null
      : grant.access_refresh_left_days > 0
        ? grant.refresh_expires_at === null
          ? null
          : Math.max(grant.access_expires_at, grant.refresh_expires_at)
        : grant.access_expires_at;
  // Browsers cap persistent cookies even when the server session has no expiry.
  const maxAge = expiry === null ? 400 * 86400 : Math.max(0, Math.ceil(expiry - Date.now() / 1000));
  res.setHeader(
    "Set-Cookie",
    `${cookieName(req)}=${body}.${sign(body)}; Max-Age=${maxAge}; HttpOnly; SameSite=Strict; Path=/${origin.startsWith("https:") ? "; Secure" : ""}`,
  );
}

const pending = new Map<string, Promise<BrowserSession | null>>();
export async function renewBrowserSession(accounts: string, grant: BrowserSession) {
  const token = grant.browser_refresh_token;
  const existing = pending.get(token);
  if (existing) {
    return existing;
  }
  const renewal = (async () => {
    const response = await fetch(new URL("/v1/auth/browser/refresh", accounts), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ refresh_token: token }),
    });
    if (response.status === 401) {
      return null;
    }
    if (!response.ok) {
      throw new Error("Account service unavailable");
    }
    const next = readBrowserSession(await response.json());
    if (!next || next.ap_user_id !== grant.ap_user_id || !unexpired(next.access_expires_at)) {
      throw new Error("Invalid browser renewal");
    }
    return next;
  })();
  pending.set(token, renewal);
  try {
    return await renewal;
  } finally {
    pending.delete(token);
  }
}
