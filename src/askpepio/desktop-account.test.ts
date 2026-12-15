import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { resolveApiKeyForProviderCore } from "../agents/model-auth-provider.js";
import { requireDesktopModelLogin } from "./desktop-account.js";

it.skipIf(process.platform !== "darwin")(
  "requests login for the signed-out account's managed endpoint only",
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "desktop-accounts-"));
    const a = path.join(root, ".askpepio");
    const b = path.join(root, ".askpepio-ap-deadbeef");
    const directory = path.join(a, "desktop-account");
    const signal = path.join(directory, "request-login");
    const endpoint = "https://managed.example/v1";
    try {
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, "sign-in-required"), endpoint);
      vi.stubEnv("OPENCLAW_STATE_DIR", a);
      await requireDesktopModelLogin("https://other.example/v1");
      await expect(access(signal)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        resolveApiKeyForProviderCore({
          provider: "vllm",
          modelBaseUrl: endpoint + "/",
          cfg: {
            models: {
              providers: { vllm: { baseUrl: endpoint, apiKey: "old-installer-key", models: [] } },
            },
          },
        }),
      ).rejects.toThrow("登录");
      await expect(requireDesktopModelLogin(endpoint)).rejects.toThrow("登录");
      await access(signal);
      vi.stubEnv("OPENCLAW_STATE_DIR", b);
      await requireDesktopModelLogin(endpoint);
      vi.stubEnv("OPENCLAW_STATE_DIR", a);
      await expect(requireDesktopModelLogin(endpoint)).rejects.toThrow("登录");
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
);
