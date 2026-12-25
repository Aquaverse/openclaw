import { expect, it, vi } from "vitest";
import { fetchGitHubApi } from "./github-api.js";

const mocks = vi.hoisted(() => ({ proxy: vi.fn(), retry: vi.fn(), close: vi.fn(async () => {}) }));
// mock-isolation: exercise the GitHub transport without reading host settings or sending tokens.
vi.mock("openclaw/plugin-sdk/fetch-runtime", () => ({
  resolveSystemReadProxy: mocks.proxy,
  createHttp1ProxyAgent: () => ({ close: mocks.close }),
}));
vi.mock("openclaw/plugin-sdk/runtime-fetch", () => ({ fetchWithRuntimeDispatcher: mocks.retry }));

it.each([false, true])(
  "rechecks the account before a single proxy retry (changed=%s)",
  async (changed) => {
    const direct = vi.fn().mockRejectedValue(new Error("ECONNRESET"));
    vi.stubGlobal("fetch", direct);
    try {
      mocks.proxy.mockResolvedValue("http://127.0.0.1:8118");
      mocks.retry.mockClear().mockResolvedValue(new Response("{}"));
      let checks = 0;
      const identity = {
        revalidate: async () => {
          checks++;
        },
        assertSelected: () => {
          if (changed && checks > 1) {
            throw new Error("account changed");
          }
        },
      };
      const pending = fetchGitHubApi(
        "https://api.github.com/repos/example/demo",
        fetch,
        "synthetic",
        undefined,
        identity,
      );
      if (changed) {
        await expect(pending).rejects.toThrow("account changed");
        expect(mocks.retry).not.toHaveBeenCalled();
      } else {
        expect((await pending).status).toBe(200);
        expect(mocks.retry).toHaveBeenCalledTimes(1);
        expect(mocks.close).toHaveBeenCalledTimes(1);
      }
      expect(direct).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
