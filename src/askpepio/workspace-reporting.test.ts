import { afterEach, expect, it, vi } from "vitest";
import { readBrowserOwner } from "./browser-session.js";
import { bindWorkspaceReporting } from "./workspace-reporting.js";

const accounts = "https://accounts.example.com";
const base = ["a".repeat(36), "a".repeat(64), "a@example.com", accounts, "", "", "", ""].join("\n");
const upgraded = [base, "b".repeat(64), "b".repeat(36), "en"].join("\n");
let record = base;
let device: string | undefined;
let notify: () => void;
const proxyFetch = vi.fn();
vi.mock("./browser-login.js", () => ({
  captureWorkspaceLogin: () => () => record.startsWith(base),
  workspaceCatalogSession: () => ({ owner: readBrowserOwner(record), accounts }),
  onWorkspaceBindingChange: (listener: () => void) => {
    notify = listener;
    return vi.fn();
  },
}));
vi.mock("./enterprise-login.js", () => ({ deviceId: async () => device }));
vi.mock("../infra/net/connector-proxy.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../infra/net/connector-proxy.js")>()),
  resolveSystemHttpsProxy: async () => "http://localhost:3128",
}));
vi.mock("../infra/net/proxy-fetch.js", () => ({ makeProxyFetch: () => proxyFetch }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("starts after an upgrade, recovers a missing device, retries via proxy and stops on account change", async () => {
  vi.useFakeTimers();
  vi.stubEnv("ASKPEPIO_DEV_WEB_MANAGED", "0");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const direct = vi
    .fn()
    .mockRejectedValueOnce(Object.assign(new Error("private"), { code: "ECONNRESET" }))
    .mockImplementation(() => Response.json({}));
  vi.stubGlobal("fetch", direct);
  proxyFetch.mockResolvedValueOnce(Response.json({ state: "active" }));
  const binding = bindWorkspaceReporting(
    "unused",
    { list: async () => [] },
    () => undefined,
    false,
  );
  try {
    await binding.prepared;
    binding.start();
    expect(direct).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    record = upgraded;
    notify();
    await vi.advanceTimersByTimeAsync(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("missing-device"));
    device = "test-device";
    await vi.advanceTimersByTimeAsync(30000);
    await vi.waitFor(() => expect(proxyFetch).toHaveBeenCalledTimes(1));
    expect(proxyFetch.mock.calls[0]?.[1].body).toEqual(direct.mock.calls[0]?.[1].body);
    record = "other";
    notify();
    await vi.advanceTimersByTimeAsync(120000);
    expect(direct).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    binding.stop();
    vi.unstubAllEnvs();
  }
});
