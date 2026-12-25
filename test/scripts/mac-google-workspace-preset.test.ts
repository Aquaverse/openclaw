import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = join(process.cwd(), "scripts/mac-google-workspace-preset.sh");
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("mac Google Workspace OAuth preset", () => {
  it("enables configured builds and disables an upgraded build when metadata is removed", () => {
    const root = mkdtempSync(join(tmpdir(), "ask-pepio-google-preset-"));
    roots.push(root);
    const appPath = join(root, "Ask Pepio.app");
    const resources = join(appPath, "Contents/Resources");
    const prefix = join(root, "prefix");
    const fakeOpenClaw = join(root, "openclaw");
    const calls = join(root, "calls.log");
    mkdirSync(resources, { recursive: true });
    mkdirSync(prefix, { recursive: true });
    writeFileSync(
      fakeOpenClaw,
      `#!/bin/bash
set -eu
state_dir="$(dirname "$0")"
if [[ "$1 $2" == "config get" ]]; then
  [[ -f "$state_dir/enabled" ]] && cat "$state_dir/enabled"
elif [[ "$1 $2" == "config set" ]]; then
  if [[ "$3" == "--batch-file" ]]; then
    "$NODE_BIN_OVERRIDE" -e '
      const fs = require("node:fs");
      const [root, batch] = process.argv.slice(1);
      let changed = false;
      for (const {path, value} of JSON.parse(fs.readFileSync(batch, "utf8"))) {
        const target = root + "/" + path.split(".").pop();
        if (fs.existsSync(target) && fs.readFileSync(target, "utf8") === String(value)) continue;
        fs.writeFileSync(target, String(value));
        fs.appendFileSync(root + "/calls.log", "set " + path + " " + value + "\\n");
        changed = true;
      }
      console.log(changed ? "Updated config paths. " + process.env.RELOAD_HINT : "No change");
    ' "$state_dir" "$4"
  else
    printf '%s' "$4" > "$state_dir/enabled"
    printf 'set %s %s\\n' "$3" "$4" >> "$state_dir/calls.log"
    echo "Updated $3. The Gateway is restarting to apply it."
  fi
elif [[ "$1 $2" == "gateway restart" ]]; then
  printf 'restart\\n' >> "$state_dir/calls.log"
fi
`,
    );
    chmodSync(fakeOpenClaw, 0o755);

    let hint = "Change will apply without restarting the gateway.";
    const execute = () => {
      execFileSync("/bin/bash", [script, "--app-path", appPath, "--prefix", prefix], {
        env: {
          ...process.env,
          OPENCLAW_BIN_OVERRIDE: fakeOpenClaw,
          NODE_BIN_OVERRIDE: process.execPath,
          RELOAD_HINT: hint,
        },
      });
    };
    const run = (clientId: string, clientSecret: string) => {
      writeFileSync(
        join(resources, "google-workspace.env"),
        `ASK_PEPIO_GMAIL_OAUTH_CLIENT_ID=${clientId}\nASK_PEPIO_GMAIL_OAUTH_CLIENT_SECRET=${clientSecret}\n`,
      );
      execute();
    };

    run("first.apps.googleusercontent.com", "first-secret");
    run("first.apps.googleusercontent.com", "first-secret");
    hint = "Restart the gateway to apply.";
    run("upgraded.apps.googleusercontent.com", "upgraded-secret");
    hint = "No gateway restart needed.";
    run("upgraded.apps.googleusercontent.com", "rotated-secret");
    rmSync(join(resources, "google-workspace.env"));
    execute();
    execute();

    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([
      "set plugins.entries.google-workspace.config.oauthClientId first.apps.googleusercontent.com",
      "set plugins.entries.google-workspace.config.oauthClientSecret first-secret",
      "set plugins.entries.google-workspace.enabled true",
      "set plugins.entries.google-workspace.config.oauthClientId upgraded.apps.googleusercontent.com",
      "set plugins.entries.google-workspace.config.oauthClientSecret upgraded-secret",
      "restart",
      "set plugins.entries.google-workspace.config.oauthClientSecret rotated-secret",
      "set plugins.entries.google-workspace.enabled false",
    ]);
  });
});
