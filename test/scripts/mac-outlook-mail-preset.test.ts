import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = join(process.cwd(), "scripts/mac-outlook-mail-preset.sh");
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("mac Outlook Mail OAuth preset", () => {
  it("enables configured builds and disables an upgraded build when metadata is removed", () => {
    const root = mkdtempSync(join(tmpdir(), "ask-pepio-outlook-preset-"));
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
  case "$3" in
    plugins.entries.outlook-mail.config.oauthClientId) [[ -f "$state_dir/client-id" ]] && cat "$state_dir/client-id" ;;
    *) [[ -f "$state_dir/enabled" ]] && cat "$state_dir/enabled" ;;
  esac
elif [[ "$1 $2" == "config set" ]]; then
  case "$3" in
    plugins.entries.outlook-mail.config.oauthClientId) printf '%s' "$4" > "$state_dir/client-id" ;;
    *) printf '%s' "$4" > "$state_dir/enabled" ;;
  esac
  printf 'set %s %s\\n' "$3" "$4" >> "$state_dir/calls.log"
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
    const run = (clientId: string) => {
      writeFileSync(
        join(resources, "outlook-mail.env"),
        `ASK_PEPIO_OUTLOOK_OAUTH_CLIENT_ID=${clientId}\n`,
      );
      execute();
    };

    run("first-client-id");
    run("first-client-id");
    run("upgraded-client-id");
    rmSync(join(resources, "outlook-mail.env"));
    execute();
    execute();

    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([
      "set plugins.entries.outlook-mail.config.oauthClientId first-client-id",
      "set plugins.entries.outlook-mail.enabled true",
      "restart",
      "set plugins.entries.outlook-mail.config.oauthClientId upgraded-client-id",
      "restart",
      "set plugins.entries.outlook-mail.enabled false",
      "restart",
    ]);
  });
});
