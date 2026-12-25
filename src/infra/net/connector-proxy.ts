import { execFile } from "node:child_process";
import { isIP } from "node:net";
import { promisify } from "node:util";
import { hasEnvHttpProxyAgentConfigured, matchesNoProxy } from "./proxy-env.js";

export function macHttpsProxy(settings: string, target: URL): string | undefined {
  const field = (name: string) =>
    settings.match(new RegExp("^\\s*" + name + "\\s*:\\s*(\\S+)\\s*$", "m"))?.[1];
  if (
    field("HTTPSEnable") !== "1" ||
    field("ProxyAutoConfigEnable") === "1" ||
    field("ProxyAutoDiscoveryEnable") === "1"
  ) {
    return;
  }
  const host = field("HTTPSProxy");
  const port = Number(field("HTTPSPort"));
  if (
    !host ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    (!isIP(host) && !/^[a-z0-9.-]+$/i.test(host))
  ) {
    return;
  }
  const exceptions = settings.match(/ExceptionsList\s*:\s*<array>\s*\{([^}]*)\}/)?.[1] ?? "";
  for (const [, rule = ""] of exceptions.matchAll(/^\s*\d+\s*:\s*(\S+)/gm)) {
    const pattern = rule
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    if (new RegExp("^" + pattern + "$", "i").test(target.hostname)) {
      return;
    }
  }
  return "http://" + (isIP(host) === 6 ? "[" + host + "]" : host) + ":" + port;
}

function isReset(cause: unknown): boolean {
  let error = cause;
  for (let depth = 0; depth < 5 && error instanceof Error; depth++, error = error.cause) {
    if (
      ("code" in error &&
        ["ECONNRESET", "UND_ERR_SOCKET", "EPIPE", "ConnectionClosed"].includes(
          String(error.code),
        )) ||
      /connection reset by peer|ECONNRESET/i.test(error.message)
    ) {
      return true;
    }
  }
  return false;
}

/** Only connector-owned, replayable reads qualify. Never replace an explicit route. */
export async function resolveSystemReadProxy(
  error: unknown,
  url: string,
  init?: RequestInit,
): Promise<string | undefined> {
  if (
    process.platform !== "darwin" ||
    init?.signal?.aborted ||
    !isReset(error) ||
    process.env.OPENCLAW_PROXY_ACTIVE === "1" ||
    hasEnvHttpProxyAgentConfigured() ||
    matchesNoProxy(url)
  ) {
    return;
  }
  if (!URL.canParse(url)) {
    return;
  }
  const target = new URL(url);
  if (target.protocol !== "https:" || target.port) {
    return;
  }
  const method = init?.method?.toUpperCase() ?? "GET";
  if ((method !== "GET" && method !== "HEAD") || init?.body != null) {
    return;
  }
  try {
    const { stdout } = await promisify(execFile)("/usr/sbin/scutil", ["--proxy"], {
      timeout: 1500,
      maxBuffer: 65536,
      signal: init?.signal ?? undefined,
    });
    return macHttpsProxy(stdout, target);
  } catch {
    // Preserve the transport error if the OS settings cannot be read.
    return undefined;
  }
}
