import { execFile } from "node:child_process";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  existsSync,
  readFileSync,
  watch,
  type FSWatcher,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { TLSSocket } from "node:tls";
import { parseEnv } from "node:util";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { resolveStateDir } from "../config/state-dir.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { isLocalDirectRequest } from "../gateway/net.js";
import { readRequestBodyWithLimit } from "../infra/http-body.js";
import { browserAccountCopy, type AccountLanguage } from "./browser-account-copy.js";
import {
  readBrowserSession,
  writeBrowserSession,
  unexpired,
  renewBrowserSession,
  type BrowserSession,
} from "./browser-session.js";
import { desktopResourcesInfo } from "./desktop-resources.js";

const loginPath = "/__askpepio/login";
const refreshPath = "/__askpepio/models/refresh";
const logoutPath = "/__askpepio/logout";
let signingOut = false;
const { resources, bundled } = desktopResourcesInfo();
const originFile = path.join(resources, "askpepio-accounts.url");
const configured =
  process.env.ASK_PEPIO_ACCOUNTS_BASE_URL?.trim() ||
  (bundled && existsSync(originFile) ? readFileSync(originFile, "utf8").trim() : "");
const directory = configured ? path.join(resolveStateDir(), "desktop-account") : "";
let watcher: FSWatcher | undefined;
let owner:
  | { id: string; secret: string; email: string; service?: string; modelsProof?: string }
  | null
  | undefined;
const workspaceListeners = new Set<() => void>();

export function onWorkspaceLogout(stop: () => void) {
  const id = currentOwner()?.id;
  const check = () => {
    if (
      signingOut ||
      !id ||
      currentOwner()?.id !== id ||
      existsSync(path.join(directory, "sign-in-required"))
    ) {
      stop();
    }
  };
  workspaceListeners.add(check);
  return () => workspaceListeners.delete(check);
}

function invalidateOwner() {
  owner = undefined;
  for (const check of workspaceListeners) {
    check();
  }
}

function currentOwner() {
  if (owner !== undefined) {
    return owner;
  }
  try {
    if (!watcher) {
      watcher = watch(directory, { persistent: false }, invalidateOwner);
      watcher.on("error", () => {
        watcher?.close();
        watcher = undefined;
        owner = undefined;
      });
    }
    if (existsSync(path.join(directory, "sign-in-required"))) {
      owner = null;
      return owner;
    }
    const [id = "", secret = "", email = "", service, , modelsProof] = readFileSync(
      path.join(directory, "browser-owner"),
      "utf8",
    )
      .trim()
      .split("\n");
    owner =
      /^[0-9a-f-]{36}$/.test(id) && /^[0-9a-f]{64}$/.test(secret)
        ? { id, secret, email, service, modelsProof }
        : null;
  } catch {
    owner = watcher ? null : undefined;
  }
  return owner;
}

export function requiresAskPepioLogin(): boolean {
  return Boolean(configured);
}

export function hasActiveAskPepioWorkspace(): boolean {
  return Boolean(configured && currentOwner());
}

// Standalone AskPepio installers have a default provider but no email login.
// A configured account service always requires the selected workspace owner.
export function hasAskPepioCronWorkspace(cfg: OpenClawConfig): boolean {
  if (configured) {
    return hasActiveAskPepioWorkspace();
  }
  if (!bundled || path.basename(path.resolve(resources, "../..")) !== "AskPepio.app") {
    return false;
  }
  const file = path.join(resources, "default-ai-provider.env");
  if (!existsSync(file)) {
    return false;
  }
  const settings = parseEnv(readFileSync(file, "utf8"));
  const id = settings.DEFAULT_AI_PROVIDER;
  const provider = id && cfg.models?.providers?.[id];
  return Boolean(
    provider &&
    provider.apiKey === id + ":manual" &&
    provider.baseUrl.replace(/\/+$/, "") === settings.DEFAULT_AI_BASE_URL?.replace(/\/+$/, ""),
  );
}

export function activeWorkspaceModelEndpoint(): string | undefined {
  // Startup may immediately follow unlock, before the directory watcher fires.
  owner = undefined;
  if (signingOut || !hasActiveAskPepioWorkspace()) {
    return undefined;
  }
  return bundled || process.env.ASKPEPIO_DEV_WEB_MANAGED === "1"
    ? workspaceModelEndpoint()
    : undefined;
}

// A new sign-in rotates the browser binding even for the same mailbox.
export function captureWorkspaceLogin() {
  const login = currentOwner();
  return () => {
    owner = undefined;
    const active = currentOwner();
    return (
      !signingOut && login != null && login.id === active?.id && login.secret === active.secret
    );
  };
}

function workspaceModelEndpoint() {
  if (bundled) {
    const settings = path.join(resources, "default-ai-provider.env");
    return existsSync(settings)
      ? parseEnv(readFileSync(settings, "utf8")).DEFAULT_AI_BASE_URL
      : undefined;
  }
  return process.env.OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL;
}

function localOrigin(req: IncomingMessage) {
  const host = req.headers.host ?? "";
  if (!isLocalDirectRequest(req) || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) {
    return null;
  }
  return (
    (req.socket instanceof TLSSocket && req.socket.encrypted ? "https://" : "http://") +
    host.toLowerCase()
  );
}

function signature(secret: string, origin: string, value: string) {
  return createHmac("sha256", secret)
    .update(origin + "\n" + value)
    .digest("hex");
}

function matches(received: string, expected: string) {
  return (
    /^[a-f0-9]{64}$/.test(received) && timingSafeEqual(Buffer.from(received), Buffer.from(expected))
  );
}

function cookieName(req: IncomingMessage) {
  return "askpepio_browser_" + req.socket.localPort;
}

function browserGrant(req: IncomingMessage): BrowserSession | boolean {
  const origin = localOrigin(req);
  const active = currentOwner();
  if (!active || !origin) {
    return false;
  }
  const prefix = cookieName(req) + "=";
  const value = req.headers.cookie
    ?.split(";")
    .map((item) => item.trim())
    .find((item) => item.startsWith(prefix))
    ?.slice(prefix.length);
  if (value?.startsWith("v2.")) {
    const [, payload, mac] = value.split(".");
    if (!payload || !matches(mac ?? "", signature(active.secret, origin, "v2." + payload))) {
      return false;
    }
    try {
      const grant = readBrowserSession(JSON.parse(Buffer.from(payload, "base64url").toString()));
      return grant?.ap_user_id === active.id ? grant : false;
    } catch {
      return false;
    }
  }
  const [expiry, mac] = value?.split(".") ?? [];
  return (
    typeof expiry === "string" &&
    Number(expiry) > Date.now() &&
    matches(mac ?? "", signature(active.secret, origin, expiry))
  );
}

function signedIn(req: IncomingMessage) {
  const grant = browserGrant(req);
  return typeof grant === "boolean" ? grant : unexpired(grant.access_expires_at);
}

export function acceptsAskPepioBrowserUpgrade(req: IncomingMessage, browserClient = false) {
  return (
    !configured ||
    (!signingOut &&
      ((!browserClient && req.headers.origin === undefined && !req.headers.cookie) ||
        (req.headers.origin === localOrigin(req) && signedIn(req))))
  );
}

function issueDesktopBridgeCookie(
  req: IncomingMessage,
  res: ServerResponse,
  secret: string,
  origin: string,
) {
  const expiry = String(Date.now() + 8 * 3600_000);
  res.setHeader(
    "Set-Cookie",
    cookieName(req) +
      "=" +
      expiry +
      "." +
      signature(secret, origin, expiry) +
      "; HttpOnly; SameSite=Strict; Path=/" +
      (origin.startsWith("https:") ? "; Secure" : ""),
  );
}

function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// Keep Gateway URL fragments in the browser through both form submissions.
const invisibleCodeCharacters = /[\s\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]/gu;
const preserveFragment = `if(location.hash&&document.forms[0]){document.forms[0].action+=location.hash}
const code=document.querySelector('input[name="code"]');
code?.addEventListener("input",()=>{
  const cleaned=code.value.replace(${invisibleCodeCharacters},"");
  if(cleaned!==code.value) code.value=cleaned;
});`;
// On development startup the account gate hands the same port to the selected Gateway.
const waitForGateway = `const workspace = document.querySelector('[data-workspace]');
async function ready() {
  try {
    const response = await fetch('/startupz', { cache: 'no-store' });
    if (response.ok && (await response.json()).status === 'started') {
      location.replace(workspace.dataset.workspace);
      return;
    }
    document.querySelector('[data-login-recovery]').hidden =
      response.headers.get('X-AskPepio-Login') !== 'required';
  } catch {}
  setTimeout(ready, 1000);
}
ready();`;

const waitForLogin =
  "async function ready(){try{const r=await fetch('/__askpepio/login',{cache:'no-store'});if(r.headers.get('X-AskPepio-Login')==='ready'){location.replace('/__askpepio/login');return}}catch{}setTimeout(ready,1000)}ready()";

function loginPage(
  lang: AccountLanguage,
  res: ServerResponse,
  status: number,
  content: string,
  script = preserveFragment,
  title = browserAccountCopy[lang].loginTitle,
) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": `default-src 'none'; script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'`,
    "Content-Language": lang,
    "Referrer-Policy": "same-origin",
  });
  res.end(`<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:16px system-ui,sans-serif;background:#f6f5f2;color:#292520;margin:0}main{max-width:24rem;margin:12vh auto;padding:2rem;background:white;border:1px solid #ddd;border-radius:16px}h1{font-size:1.5rem}label,input,button{display:block}input,button{font:inherit;box-sizing:border-box;width:100%;margin-top:.6rem;padding:.7rem}button{cursor:pointer}p[role=alert]{color:#a32e27}</style>
<main><h1>${title}</h1>${content}<script>${script}</script></main></html>`);
}

function form(
  lang: AccountLanguage,
  res: ServerResponse,
  next: string,
  challenge = "",
  error = "",
  status = 200,
  dev = false,
) {
  const copy = browserAccountCopy[lang];
  loginPage(
    lang,
    res,
    status,
    `<p>${challenge ? copy.sent : dev ? copy.devIntro : copy.ownerIntro}</p>${error ? '<p role="alert">' + escape(error) + "</p>" : ""}
<form method="post" action="${loginPath}"><input type="hidden" name="next" value="${escape(next)}">
${challenge ? '<input type="hidden" name="challenge" value="' + escape(challenge) + '"><label>' + copy.otp + '<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required autofocus></label>' : "<label>" + copy.email + '<input type="email" name="email" autocomplete="email" required autofocus></label>'}
<button>${challenge ? copy.submit : copy.send}</button></form>${challenge ? '<p><a href="' + escape(next) + '">' + copy.resend + "</a></p>" : ""}`,
  );
}

export async function handleAskPepioBrowser(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  startup?: {
    accounts: string;
    activate: (
      login: Record<string, unknown>,
      origin: string,
    ) => Promise<{ secret: string; fragment: string }>;
    ready: () => void;
  },
): Promise<boolean> {
  if (!configured && !startup) {
    return false;
  }
  const requested = URL.parse(req.url ?? "/", "http://localhost")?.searchParams.get("lang");
  const saved = req.headers.cookie?.match(/(?:^|;\s*)askpepio_language=(en|zh-CN)(?:;|$)/)?.[1];
  const preferred =
    requested || saved || req.headers["accept-language"]?.split(/[,;]/)[0]?.trim() || "en";
  const lang: AccountLanguage = /^zh(?:-|$)/i.test(preferred) ? "zh-CN" : "en";
  const copy = browserAccountCopy[lang];
  const login = pathname === loginPath;
  // Non-browser service transports retain their own Gateway authentication.
  if (
    !login &&
    !req.headers.origin &&
    !req.headers.cookie &&
    !req.headers["sec-fetch-mode"] &&
    !req.headers.accept?.includes("text/html") &&
    (["/health", "/healthz", "/ready", "/readyz"].includes(pathname) ||
      pathname.startsWith("/hooks/") ||
      (pathname.startsWith("/api/") && req.headers.authorization) ||
      pathname.startsWith("/v1/"))
  ) {
    return false;
  }
  const origin = localOrigin(req);
  if (!origin) {
    res.writeHead(403).end("Local AskPepio browser access required");
    return true;
  }
  // The desktop writes outside this process. A new document or login must observe
  // an account switch even if the filesystem notification is still queued.
  if (
    login ||
    pathname === logoutPath ||
    pathname === refreshPath ||
    req.headers["sec-fetch-mode"] === "navigate" ||
    req.headers.accept?.includes("text/html")
  ) {
    owner = undefined;
  }
  const managedDev =
    !startup &&
    process.env.OPENCLAW_PROFILE === "dev" &&
    process.env.ASKPEPIO_DEV_WEB_MANAGED === "1";
  if (startup && pathname === "/startupz") {
    // Only the selected Gateway can evaluate the new browser session.
    res.writeHead(503, { "Cache-Control": "no-store" }).end();
    return true;
  }
  if (!startup && signingOut) {
    res.writeHead(503, { "Cache-Control": "no-store" }).end();
    return true;
  }
  let grant = startup ? false : browserGrant(req);
  let authenticated = typeof grant === "boolean" ? grant : unexpired(grant.access_expires_at);
  if (
    typeof grant !== "boolean" &&
    grant.access_expires_at !== null &&
    grant.access_refresh_left_days > 0 &&
    unexpired(grant.refresh_expires_at) &&
    grant.access_expires_at - Date.now() / 1000 < grant.access_refresh_left_days * 86400
  ) {
    const active = currentOwner();
    if (active) {
      try {
        const next = await renewBrowserSession(configured, grant);
        authenticated = Boolean(next) && currentOwner()?.secret === active.secret;
        if (next && authenticated) {
          grant = next;
          writeBrowserSession(req, res, origin, next, (value) =>
            signature(active.secret, origin, value),
          );
        }
        if (!next) {
          res.setHeader(
            "Set-Cookie",
            cookieName(req) + "=; Max-Age=0; HttpOnly; SameSite=Strict; Path=/",
          );
        }
      } catch {
        if (!authenticated) {
          res.writeHead(503, { "Cache-Control": "no-store", "Retry-After": "5" }).end(copy.offline);
          return true;
        }
      }
    }
  }
  if (pathname === refreshPath) {
    res.setHeader("Cache-Control", "no-store");
    if (startup || !authenticated || req.method !== "POST" || req.headers.origin !== origin) {
      res.writeHead(403).end();
      return true;
    }
    const current = captureWorkspaceLogin();
    const target = activeWorkspaceModelEndpoint();
    try {
      const active = currentOwner();
      if (target && active && current()) {
        const { refreshWorkspaceModels } = await import("./workspace-model-catalog.js");
        await refreshWorkspaceModels(target, current, {
          accounts: configured,
          owner: active,
          grant: typeof grant === "boolean" ? undefined : grant,
        });
      }
      res.writeHead(204).end();
    } catch {
      console.warn("[AskPepio] Model refresh failed; retaining the current catalog.");
      res.writeHead(503).end();
    }
    return true;
  }
  if (pathname === logoutPath) {
    if (startup || !authenticated) {
      res
        .writeHead(req.method === "GET" ? 303 : 403, {
          Location: loginPath,
          "Cache-Control": "no-store",
        })
        .end();
      return true;
    }
    if (req.method === "HEAD") {
      const email = currentOwner()?.email;
      if (email) {
        res.setHeader("X-AskPepio-Email", encodeURIComponent(email));
      }
      res.writeHead(204, { "X-AskPepio-Logout": "available", "Cache-Control": "no-store" }).end();
      return true;
    }
    if (req.method === "GET") {
      if (requested) {
        res.setHeader(
          "Set-Cookie",
          "askpepio_language=" + lang + "; Path=/__askpepio; HttpOnly; SameSite=Strict",
        );
      }
      loginPage(
        lang,
        res,
        200,
        `<p>${managedDev ? copy.logoutInfo : copy.browserLogoutInfo}</p><form action="${logoutPath}" method="post"><button>${copy.logoutAction}</button></form><p><a href="/">${copy.workspace}</a></p>`,
        "",
        copy.logoutTitle,
      );
      return true;
    }
    if (
      req.method !== "POST" ||
      req.headers.origin !== origin ||
      req.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded"
    ) {
      res.writeHead(403).end();
      return true;
    }
    if (managedDev) {
      const record = path.join(directory, "browser-owner");
      const pending = record + "." + randomBytes(12).toString("hex");
      // Preserve ownership but retire every browser grant for this development session.
      writeFileSync(pending, currentOwner()!.id + "\n" + randomBytes(32).toString("hex"), {
        flag: "wx",
        mode: 0o600,
      });
      renameSync(pending, record);
      signingOut = true;
    } else {
      // The native account owner consumes this same lock on launch and while running.
      const marker = path.join(directory, "sign-in-required");
      const pending = marker + "." + randomBytes(12).toString("hex");
      writeFileSync(pending, workspaceModelEndpoint() ?? "", { flag: "wx", mode: 0o600 });
      renameSync(pending, marker);
      rmSync(path.join(directory, "browser-owner"), { force: true });
    }
    invalidateOwner();
    if (typeof grant !== "boolean") {
      const revocation = fetch(new URL("/v1/auth/browser/logout", configured), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(3000),
        body: JSON.stringify({ refresh_token: grant.browser_refresh_token }),
      }).catch(() => undefined);
      // The desktop can stop this Gateway as soon as it sees the lock. Flush the
      // browser response immediately; only the dev server controls its own exit.
      if (managedDev) {
        await revocation;
      }
    }
    res.setHeader(
      "Set-Cookie",
      cookieName(req) + "=; Max-Age=0; HttpOnly; SameSite=Strict; Path=/",
    );
    if (!managedDev) {
      loginPage(
        lang,
        res,
        200,
        `<p>${copy.desktopLogin}</p><p>${copy.desktopHelp}</p>`,
        "",
        copy.closingTitle,
      );
      // The user may have quit the native UI while leaving the LaunchAgent running.
      const app = path.resolve(resources, "../..");
      if (bundled && process.platform === "darwin" && path.basename(app) === "AskPepio.app") {
        execFile("/usr/bin/open", [app], (error) => {
          if (error) {
            console.warn("[AskPepio] Could not reopen the desktop sign-in window.");
          }
        });
      }
      return true;
    }
    res.once("close", () => process.kill(process.pid, "SIGTERM"));
    loginPage(
      lang,
      res,
      200,
      `<p>${copy.closing}</p><a href="${loginPath}">${copy.back}</a>`,
      waitForLogin,
      copy.closingTitle,
    );
    return true;
  }
  if (managedDev && login && req.method === "GET" && authenticated) {
    loginPage(
      lang,
      res,
      200,
      `<p><a href="/">${copy.workspace}</a></p><a href="${logoutPath}">${copy.switchAccount}</a>`,
      "",
      copy.signedIn,
    );
    return true;
  }
  if (!startup && !login && authenticated) {
    return false;
  }
  const active = startup ? null : currentOwner();
  if (!active && !startup) {
    res.setHeader("X-AskPepio-Login", "required");
    loginPage(
      lang,
      res,
      403,
      `<p role="alert">${copy.desktopLogin}</p>
<p>${copy.desktopHelp}</p>
<a href="">${copy.refresh}</a>`,
    );
    return true;
  }
  if (login && req.method === "GET") {
    if (startup) {
      res.setHeader("X-AskPepio-Login", "ready");
    }
    form(lang, res, "/", "", "", 200, Boolean(startup));
    return true;
  }
  if (!login) {
    const proof = req.headers["x-askpepio-desktop"];
    if (
      active &&
      typeof proof === "string" &&
      /^\d{10}\.[a-f0-9]{64}$/.test(proof) &&
      Math.abs(Date.now() / 1000 - Number(proof.slice(0, 10))) < 30 &&
      matches(proof.slice(11), signature(active.secret, origin, "desktop:" + proof.slice(0, 10)))
    ) {
      issueDesktopBridgeCookie(req, res, active.secret, origin);
      return false;
    }
    if (
      req.method === "GET" &&
      (req.headers.accept?.includes("text/html") || req.headers["sec-fetch-mode"] === "navigate")
    ) {
      form(lang, res, req.url ?? "/", "", "", 200, Boolean(startup));
    } else {
      res.writeHead(401, { "Cache-Control": "no-store", "X-AskPepio-Login": "required" }).end();
    }
    return true;
  }
  if (
    req.method !== "POST" ||
    req.headers.origin !== origin ||
    req.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded"
  ) {
    form(lang, res, "/", "", copy.invalidRequest, 403);
    return true;
  }
  const fields = new URLSearchParams(
    await readRequestBodyWithLimit(req, { maxBytes: 4096, timeoutMs: 5000 }),
  );
  const target = URL.parse(fields.get("next") ?? "/", origin);
  const next =
    target?.origin === origin && !target.pathname.startsWith("//") && target.pathname !== loginPath
      ? target.pathname + target.search
      : "/";
  const challenge = fields.get("challenge") ?? "";
  try {
    const accounts = new URL(startup?.accounts ?? configured);
    if (accounts.protocol !== "https:") {
      throw new Error("Invalid accounts origin");
    }
    const response = await fetch(
      new URL(
        challenge ? (startup ? "/v1/auth/login" : "/v1/auth/browser/verify") : "/v1/auth/code",
        accounts,
      ),
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          challenge
            ? {
                challenge_id: challenge,
                code: fields.get("code")?.replace(invisibleCodeCharacters, ""),
                ...(startup ? { browser_session: true } : {}),
              }
            : { email: fields.get("email"), language: lang },
        ),
      },
    );
    if (!response.ok) {
      const errors: Record<number, string> = {
        401: copy.expired,
        403: challenge ? copy.forbidden : copy.domainDenied,
        422: challenge ? copy.expired : copy.emailInvalid,
        429: copy.rate,
        503: challenge ? copy.failed : copy.deliveryFailed,
      };
      const message = errors[response.status] ?? copy.failed;
      form(lang, res, next, challenge, message, response.status, Boolean(startup));
      return true;
    }
    const data: unknown = await response.json();
    if (!isRecord(data)) {
      throw new Error("Invalid verification response");
    }
    if (!challenge && typeof data.challenge_id === "string") {
      form(lang, res, next, data.challenge_id, "", 200, Boolean(startup));
      return true;
    }
    const session = readBrowserSession(data);
    if (!session || !unexpired(session.access_expires_at)) {
      throw new Error("Missing browser session from account service");
    }
    if (startup && challenge) {
      let activation: Awaited<ReturnType<typeof startup.activate>>;
      try {
        activation = await startup.activate(data, origin);
      } catch {
        form(lang, res, next, "", copy.setup, 503, true);
        return true;
      }
      if (res.destroyed) {
        startup.ready();
        return true;
      }
      writeBrowserSession(req, res, origin, session, (value) =>
        signature(activation.secret, origin, value),
      );
      res.once("close", startup.ready);
      loginPage(
        lang,
        res,
        200,
        `<p data-workspace="${escape(next + activation.fragment)}">${copy.opening}</p><p hidden data-login-recovery>${copy.sessionUnavailable} <a href="${loginPath}">${copy.back}</a></p>`,
        waitForGateway,
      );
      return true;
    }
    owner = undefined;
    if (
      !active ||
      !challenge ||
      data.ap_user_id !== active.id ||
      currentOwner()?.secret !== active.secret
    ) {
      form(lang, res, next, "", copy.mismatch, 403);
      return true;
    }
    writeBrowserSession(req, res, origin, session, (value) =>
      signature(active.secret, origin, value),
    );
    res.writeHead(303, { Location: next, "Cache-Control": "no-store" }).end();
  } catch {
    form(lang, res, next, challenge, copy.offline, 503, Boolean(startup));
  }
  return true;
}
