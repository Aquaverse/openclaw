import { expect, it, vi } from "vitest";
import {
  isConnectorTransportFailure,
  macHttpsProxy,
  resolveSystemReadProxy,
} from "./connector-proxy.js";

const target = new URL("https://api.github.com/search/issues");
const config = "  HTTPSEnable : 1\n  HTTPSProxy : 127.0.0.1\n  HTTPSPort : 8118\n";

it("uses the configured HTTPS tunnel and respects exclusions and disabled proxies", () => {
  expect(macHttpsProxy(config, target)).toBe("http://127.0.0.1:8118");
  for (const disabled of [
    config.replace("Enable : 1", "Enable : 0"),
    config + "ProxyAutoConfigEnable : 1",
    config.replace("8118", "99999"),
    config + "ExceptionsList : <array> {\n  0 : *.github.com\n}",
  ]) {
    expect(macHttpsProxy(disabled, target)).toBeUndefined();
  }
});

it("excludes writes, cancellations, HTTP failures and ambient bypasses", async () => {
  const reset = new Error("fetch failed", { cause: new Error("ECONNRESET") });
  expect(await resolveSystemReadProxy(reset, target.href, { method: "POST" })).toBeUndefined();
  expect(
    await resolveSystemReadProxy(reset, target.href, { signal: AbortSignal.abort() }),
  ).toBeUndefined();
  expect(await resolveSystemReadProxy(new Error("HTTP 403"), target.href)).toBeUndefined();
  vi.stubEnv("no_proxy", "api.github.com");
  try {
    expect(await resolveSystemReadProxy(reset, target.href)).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "ETIMEDOUT",
])("recognizes nested %s for a read retry", (code) => {
  expect(
    isConnectorTransportFailure(
      new Error("fetch failed", { cause: Object.assign(new Error("network"), { code }) }),
    ),
  ).toBe(true);
});
it("does not retry certificate errors or HTTP responses", () => {
  expect(
    isConnectorTransportFailure(
      Object.assign(new Error("TLS"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" }),
    ),
  ).toBe(false);
  expect(isConnectorTransportFailure(new Error("HTTP 403"))).toBe(false);
});
