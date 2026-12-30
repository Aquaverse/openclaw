import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { shouldDiscoverDesktopChannelTools } from "./desktop-channel-tools.js";

it("rechecks WhatsApp presence across link, account switch and logout without disabling setup", () => {
  const root = mkdtempSync(join(tmpdir(), "desktop-presence-"));
  try {
    const plugin = {
      id: "whatsapp",
      origin: "bundled",
      rootDir: fileURLToPath(new URL("../../extensions/whatsapp/", import.meta.url)),
    } as const;
    const installed = {
      ...plugin,
      origin: "global",
      packageName: "@openclaw/whatsapp",
      packageChannel: {
        id: "whatsapp",
        persistedAuthState: { specifier: "./auth-presence", exportName: "hasAnyWhatsAppAuth" },
      },
    } as const;
    const env = {
      OPENCLAW_LAUNCHD_LABEL: "ai.pepio",
      OPENCLAW_STATE_DIR: root,
      OPENCLAW_OAUTH_DIR: join(root, "credentials"),
    };
    const enabled = () => shouldDiscoverDesktopChannelTools(plugin, {}, env);
    expect(enabled()).toBe(false);
    expect(shouldDiscoverDesktopChannelTools(installed, {}, env)).toBe(false);
    expect(shouldDiscoverDesktopChannelTools({ ...installed, packageName: "other" }, {}, env)).toBe(
      true,
    );
    expect(shouldDiscoverDesktopChannelTools(plugin, {}, env, "whatsapp")).toBe(true);
    expect(shouldDiscoverDesktopChannelTools(plugin, {}, env, "webchat", ["whatsapp_login"])).toBe(
      true,
    );
    expect(shouldDiscoverDesktopChannelTools(plugin, {}, {})).toBe(true);
    const dir = join(env.OPENCLAW_OAUTH_DIR, "whatsapp", "default");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "creds.json"), JSON.stringify({ registered: true }));
    expect(enabled()).toBe(true);
    expect(shouldDiscoverDesktopChannelTools(installed, {}, env)).toBe(true);
    expect(
      shouldDiscoverDesktopChannelTools(
        plugin,
        {},
        {
          ...env,
          OPENCLAW_OAUTH_DIR: join(root, "other"),
          OPENCLAW_STATE_DIR: join(root, "other"),
        },
      ),
    ).toBe(false);
    rmSync(join(dir, "creds.json"));
    expect(enabled()).toBe(false);
    expect(shouldDiscoverDesktopChannelTools(installed, {}, env)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
