import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";

it.each(["build/bin/bun", "service/bun"])(
  "binds %s to the signed-in desktop workspace",
  async (exe) => {
    const state = await mkdtemp(path.join(os.tmpdir(), "desktop-runtime-"));
    const resources = path.join(state, "AskPepio.app/Contents/Resources");
    const runtime = path.join(state, "runtime");
    await mkdir(runtime);
    await mkdir(resources, { recursive: true });
    await symlink(resources, path.join(runtime, "askpepio-app-resources"));
    await writeFile(path.join(resources, "askpepio-accounts.url"), "https://accounts.invalid");
    await writeFile(
      path.join(resources, "default-ai-provider.env"),
      "DEFAULT_AI_BASE_URL=https://models.invalid",
    );
    vi.stubEnv("OPENCLAW_STATE_DIR", state);
    vi.stubEnv("ASK_PEPIO_ACCOUNTS_BASE_URL", undefined);
    const original = process.execPath;
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    try {
      Object.defineProperty(process, "platform", { value: "darwin" });
      process.execPath = path.join(runtime, exe);
      vi.resetModules();
      const login = await import("./browser-login.js");
      expect(login.requiresAskPepioLogin()).toBe(true);
      expect(login.hasAskPepioCronWorkspace({})).toBe(false);
      const dir = path.join(state, "desktop-account");
      await mkdir(dir);
      await writeFile(
        path.join(dir, "browser-owner"),
        [crypto.randomUUID(), "a".repeat(64), "test@example.org"].join("\n"),
      );
      expect(login.activeWorkspaceModelEndpoint()).toBe("https://models.invalid");
      expect(login.hasAskPepioCronWorkspace({})).toBe(true);
      await writeFile(path.join(dir, "sign-in-required"), "");
      expect(login.activeWorkspaceModelEndpoint()).toBeUndefined();
      expect(login.hasAskPepioCronWorkspace({})).toBe(false);
    } finally {
      process.execPath = original;
      Object.defineProperty(process, "platform", platform);
      vi.unstubAllEnvs();
      vi.resetModules();
      await rm(state, { recursive: true, force: true });
    }
  },
);
