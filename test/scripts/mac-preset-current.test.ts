import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("skips CLI only for matching local presets and rechecks each account and secret rotation", () => {
  const root = mkdtempSync(join(tmpdir(), "askpepio-presets-"));
  try {
    const resources = join(root, "Contents/Resources");
    mkdirSync(resources, { recursive: true });
    copyFileSync("scripts/mac-preset-current.mjs", join(resources, "mac-preset-current.mjs"));
    writeFileSync(
      join(resources, "google-workspace.env"),
      "ASK_PEPIO_GMAIL_OAUTH_CLIENT_ID=example\nASK_PEPIO_GMAIL_OAUTH_CLIENT_SECRET=new\n",
    );
    writeFileSync(join(resources, "nexus-preset.env"), "NEXUS_PRESET=1\nNEXUS_PRESET_VERSION=7\n");
    const cli = join(root, "cli");
    const calls = join(root, "calls");
    writeFileSync(calls, "");
    writeFileSync(cli, '#!/bin/bash\necho "$1 $2" >> "$CALLS"\nexit 1\n', { mode: 0o755 });
    const run = (prefix: string, plugin: string) =>
      execFileSync(
        "/bin/bash",
        [
          `scripts/mac-${plugin}-preset.sh`,
          "--app-path",
          root,
          "--prefix",
          prefix,
          "--repair-missing",
        ],
        {
          env: {
            PATH: process.env.PATH,
            HOME: root,
            CALLS: calls,
            OPENCLAW_NEXUS_PRESET_LOG: join(root, "preset.log"),
            NODE_BIN_OVERRIDE: process.execPath,
            OPENCLAW_BIN_OVERRIDE: cli,
            OPENCLAW_STATE_DIR: prefix,
            OPENCLAW_CONFIG_PATH: join(prefix, "openclaw.json"),
          },
        },
      );
    const a = join(root, "a");
    const b = join(root, "b");
    for (const prefix of [a, b]) {
      mkdirSync(prefix);
      writeFileSync(join(prefix, ".nexus-preset-applied"), "7");
      writeFileSync(
        join(prefix, "openclaw.json"),
        JSON.stringify({
          plugins: {
            entries: {
              "google-workspace": {
                enabled: true,
                config: {
                  oauthClientId: "example",
                  oauthClientSecret: prefix === a ? "new" : "old",
                },
              },
              ...(prefix === a ? { "nexus-agent-core": { enabled: true } } : {}),
            },
          },
        }),
      );
    }
    const check = (prefix: string) =>
      execFileSync(
        process.execPath,
        [join(resources, "mac-preset-current.mjs"), prefix, "mail-presets", resources],
        { env: { HOME: root } },
      );
    expect(() => check(a)).not.toThrow();
    expect(() => check(b)).toThrow();
    writeFileSync(join(resources, "outlook-mail.env"), "ASK_PEPIO_OUTLOOK_OAUTH_CLIENT_ID=changed");
    expect(() => check(a)).toThrow();
    rmSync(join(resources, "outlook-mail.env"));
    for (const name of ["google-workspace", "outlook-mail", "nexus"]) {
      run(a, name);
    }
    expect(readFileSync(calls, "utf8")).toBe("");
    run(b, "google-workspace");
    run(b, "nexus");
    expect(readFileSync(calls, "utf8")).toBe("config set\nconfig get\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
