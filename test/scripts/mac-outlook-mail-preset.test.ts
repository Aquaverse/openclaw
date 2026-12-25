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
echo "$1 $2" >> "$state_dir/commands"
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
    const run = (clientId: string) => {
      writeFileSync(
        join(resources, "outlook-mail.env"),
        `ASK_PEPIO_OUTLOOK_OAUTH_CLIENT_ID=${clientId}\n`,
      );
      execute();
    };

    run("first-client-id");
    expect(readFileSync(join(root, "commands"), "utf8").trim().split("\n")).toEqual(["config set"]);
    run("first-client-id");
    hint = "Restart the gateway to apply.";
    run("upgraded-client-id");
    rmSync(join(resources, "outlook-mail.env"));
    execute();
    execute();

    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([
      "set plugins.entries.outlook-mail.config.oauthClientId first-client-id",
      "set plugins.entries.outlook-mail.enabled true",
      "set plugins.entries.outlook-mail.config.oauthClientId upgraded-client-id",
      "restart",
      "set plugins.entries.outlook-mail.enabled false",
    ]);
  });
});
