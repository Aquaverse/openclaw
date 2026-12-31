import { logInfo } from "openclaw/plugin-sdk/logging-core";
import { asOptionalRecord } from "openclaw/plugin-sdk/string-coerce-runtime";

export function mailFailure(error: unknown) {
  const detail = asOptionalRecord(error);
  const message = error instanceof Error ? error.message : "";
  const code = detail?.code;
  if (code === "LiteralTooLarge") {
    return "literal-limit";
  }
  if (detail?.authenticationFailed || code === "EAUTH" || detail?.responseCode === 535) {
    return "auth";
  }
  if (/WRONG_VERSION_NUMBER|wrong version number|unknown protocol/i.test(message)) {
    return "tls-mode";
  }
  if (code === "ETLS" || /CERT|SSL|TLS/i.test(String(code))) {
    return "tls";
  }
  if (
    code === "GREETING_TIMEOUT" ||
    (code === "ETIMEDOUT" &&
      (detail?.timeoutType === "GREETING_TIMEOUT" || /^Greeting never received$/i.test(message)))
  ) {
    return "greeting";
  }
  if (code === "CONNECT_TIMEOUT" || detail?.timeoutType === "CONNECT_TIMEOUT") {
    return "connect";
  }
  // ImapFlow may attach a library-specific originalCode to an EPROXY failure.
  if (code === "EPROXY" || /^Failed to setup proxy connection/i.test(message)) {
    return "network";
  }
  const networkCode = String(detail?.originalCode ?? code);
  if (/^(ENOTFOUND|EAI_AGAIN|EDNS)$/.test(networkCode)) {
    return "dns";
  }
  if (
    /^(EPROXY|ECONNRESET|ECONNREFUSED|ENETDOWN|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|ETIMEOUT|EPIPE|EConnectionClosed)$/.test(
      networkCode,
    )
  ) {
    return detail?.syscall === "connect" ? "connect" : "network";
  }
  return "other";
}

export function canRetryMailConnection(error: unknown, sending = false) {
  const phase = mailFailure(error);
  if (!sending) {
    return ["connect", "dns", "network", "greeting"].includes(phase);
  }
  // Nodemailer can label late socket failures CONN too. Only accept proof of
  // DNS, TCP setup or the initial banner, never a reset during/after DATA.
  const command = asOptionalRecord(error)?.command;
  return (!command || command === "CONN") && ["connect", "dns", "greeting"].includes(phase);
}

export async function mailProxy(
  host: string,
  port: number,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (signal?.aborted || process.env.OPENCLAW_PROXY_ACTIVE === "1") {
    return;
  }
  const authority = host.includes(":") && !host.startsWith("[") ? "[" + host + "]" : host;
  const target = URL.parse("https://" + authority + ":" + port);
  if (
    !target ||
    target.hostname.toLowerCase() !== authority.toLowerCase() ||
    target.username ||
    target.password ||
    target.pathname !== "/" ||
    target.search ||
    target.hash
  ) {
    return;
  }
  const { matchesNoProxy, resolveEnvHttpProxyAgentOptions, resolveSystemHttpsProxy } =
    await import("openclaw/plugin-sdk/fetch-runtime");
  if (matchesNoProxy(target)) {
    return;
  }
  // Check port-specific exclusions above; macOS HTTPS CONNECT settings use host rules.
  const configured =
    resolveEnvHttpProxyAgentOptions()?.httpsProxy ??
    (await resolveSystemHttpsProxy("https://" + target.hostname, signal));
  const proxy = configured && URL.parse(configured);
  if (
    proxy &&
    ["http:", "https:"].includes(proxy.protocol) &&
    !proxy.username &&
    !proxy.password &&
    !proxy.search &&
    !proxy.hash &&
    proxy.pathname === "/"
  ) {
    return proxy.origin;
  }
  return undefined;
}

// A proxy must never see plaintext IMAP credentials.
export function imapRoute(proxy: string | undefined, secure: boolean) {
  return proxy ? { proxy, ...(!secure ? { doSTARTTLS: true } : {}) } : {};
}

export function logMailAttempt(
  protocol: "imap" | "smtp",
  operation: "connect" | "verify" | "send" | "session",
  proxy: string | undefined,
  start: number,
  result: ReturnType<typeof mailFailure> | "ok",
) {
  logInfo(
    `[mail] protocol=${protocol} operation=${operation} route=${proxy ? "proxy" : "direct"} result=${result} elapsedMs=${Math.round(performance.now() - start)}`,
  );
}
