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
  key="$3"
  case "$key" in
    plugins.entries.google-workspace.config.oauthClientId)
      [[ -f "$state_dir/client-id" ]] && cat "$state_dir/client-id" ;;
    plugins.entries.google-workspace.config.oauthClientSecret)
      [[ -f "$state_dir/client-secret" ]] && cat "$state_dir/client-secret" ;;
    *)
      [[ -f "$state_dir/enabled" ]] && cat "$state_dir/enabled" ;;
  esac
elif [[ "$1 $2" == "config set" ]]; then
  key="$3"
  value="$4"
  case "$key" in
    plugins.entries.google-workspace.config.oauthClientId)
      printf '%s' "$value" > "$state_dir/client-id" ;;
    plugins.entries.google-workspace.config.oauthClientSecret)
      printf '%s' "$value" > "$state_dir/client-secret" ;;
    *)
      printf '%s' "$value" > "$state_dir/enabled" ;;
  esac
  printf 'set %s %s\\n' "$key" "$value" >> "$state_dir/calls.log"
elif [[ "$1 $2" == "gateway restart" ]]; then
  printf 'restart\\n' >> "$state_dir/calls.log"
fi
`,
    );
    chmodSync(fakeOpenClaw, 0o755);

    const execute = () => {
      execFileSync("/bin/bash", [script, "--app-path", appPath, "--prefix", prefix], {
        env: { ...process.env, OPENCLAW_BIN_OVERRIDE: fakeOpenClaw },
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
    run("upgraded.apps.googleusercontent.com", "upgraded-secret");
    rmSync(join(resources, "google-workspace.env"));
    execute();
    execute();

    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([
      "set plugins.entries.google-workspace.config.oauthClientId first.apps.googleusercontent.com",
      "set plugins.entries.google-workspace.config.oauthClientSecret first-secret",
      "set plugins.entries.google-workspace.enabled true",
      "restart",
      "set plugins.entries.google-workspace.config.oauthClientId upgraded.apps.googleusercontent.com",
      "set plugins.entries.google-workspace.config.oauthClientSecret upgraded-secret",
      "restart",
      "set plugins.entries.google-workspace.enabled false",
      "restart",
    ]);
  });
});
