import * as runtime from "openclaw/plugin-sdk/fetch-runtime";
import * as ssrf from "openclaw/plugin-sdk/ssrf-runtime";
import { expect, it, vi, afterEach } from "vitest";
import { fetchXService } from "./fetch.js";

afterEach(() => {
  vi.restoreAllMocks();
});
it("retries X reads on a different dispatcher and rechecks authority", async () => {
  const retry = vi
    .spyOn(runtime, "resolveSystemReadProxy")
    .mockResolvedValue("http://127.0.0.1:8118");
  const active = vi.fn();
  const guard = vi.spyOn(ssrf, "fetchWithSsrFGuard").mockImplementation(async (options) => {
    await options.fetchImpl?.(options.url, options.init);
    throw new Error("unexpected request");
  });
  const transport = await import("openclaw/plugin-sdk/runtime-fetch");
  vi.spyOn(transport, "fetchWithRuntimeDispatcher")
    .mockRejectedValueOnce(new Error("ECONNRESET"))
    .mockRejectedValueOnce(new Error("second failure"));
  await expect(fetchXService("api.x.com", "/2/users/me", {}, active)).rejects.toThrow(
    "second failure",
  );
  expect(retry).toHaveBeenCalledTimes(1);
  expect(active).toHaveBeenCalledTimes(2);
  expect(guard).toHaveBeenLastCalledWith(
    expect.objectContaining({
      maxRedirects: 0,
      dispatcherPolicy: expect.objectContaining({ proxyUrl: "http://127.0.0.1:8118" }),
    }),
  );
});

it.each(["/2/oauth2/token", "/2/tweets/search/recent"])(
  "sends %s only once even on reset",
  async (path) => {
    const token = path.endsWith("/token");
    vi.spyOn(runtime, "resolveSystemHttpsProxy").mockResolvedValue("http://127.0.0.1:8118");
    const guard = vi.spyOn(ssrf, "fetchWithSsrFGuard").mockRejectedValue(new Error("ECONNRESET"));
    await expect(
      fetchXService(
        "api.x.com",
        path,
        { method: token ? "POST" : "GET" },
        undefined,
        undefined,
        token ? "standard" : "metered",
      ),
    ).rejects.toThrow("ECONNRESET");
    expect(guard).toHaveBeenCalledTimes(1);
    expect(guard).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "trusted_explicit_proxy", maxRedirects: 0 }),
    );
  },
);
