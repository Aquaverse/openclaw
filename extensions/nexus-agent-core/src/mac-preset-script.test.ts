// Shell-level regression tests for the macOS installer pieces that touch user config. They run the real scripts
// (scripts/mac-nexus-preset.sh, and the default-ai-provider.env generator inside scripts/build-mac-installer.sh) under
// bash with a fake `openclaw` CLI that records every call, so "wrote nothing", "restarted once" and "left the file
// sourceable" are asserted, not assumed. Skipped where the repo-root scripts are absent or bash is not available.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

const scriptsDir =
  process.env.NEXUS_SCRIPTS_DIR ?? path.resolve(import.meta.dirname, "..", "..", "..", "scripts");
const presetScript = path.join(scriptsDir, "mac-nexus-preset.sh");
const buildScript = path.join(scriptsDir, "build-mac-installer.sh");
const defaultProviderSetupScript = path.join(scriptsDir, "mac-default-provider-setup.sh");
const runnable =
  process.platform !== "win32" &&
  fs.existsSync(presetScript) &&
  fs.existsSync(buildScript) &&
  fs.existsSync(defaultProviderSetupScript);

const PROVIDER = "plugins.entries.nexus-agent-core";
const BROWSER_FAKE_IP_POLICY = "browser.ssrfPolicy.allowRfc2544BenchmarkRange";
const WEB_FETCH_FAKE_IP_POLICY = "tools.web.fetch.ssrfPolicy.allowRfc2544BenchmarkRange";
const SWITCHES = [
  "worksEnabled",
  "decisionsEnabled",
  "claimsEnabled",
  "preferencesEnabled",
  "watchersEnabled",
];
// Version 3 so a stray marker from another test can never match by accident.
const PRESET_VERSION = "3";

// A stand-in for `openclaw`: config values live in files named after their path, every invocation is logged.
const FAKE_CLI = `#!/bin/bash
S="$FAKE_STATE"
echo "$*" >>"$S/calls.log"
case "$1 $2" in
  "config get") f="$S/cfg/$3"; if [[ -f "$f" ]]; then cat "$f"; else exit 1; fi ;;
  "config set")
    if [[ "$3" == "--batch-json" ]]; then
      "${process.execPath}" -e '
        const fs = require("node:fs");
        for (const {path, value} of JSON.parse(process.argv[1])) {
          fs.writeFileSync(process.env.FAKE_STATE + "/cfg/" + path, JSON.stringify(value));
        }
      ' "$4" || exit 1
    else
      printf '%s' "$4" >"$S/cfg/$3"
    fi ;;
  "plugins enable")
    printf true >"$S/cfg/plugins.entries.$3.enabled"
    printf '{"nexus-agent-core":{}}' >"$S/cfg/plugins.entries"
    ;;
  "gateway restart") ;;
esac
exit 0
`;

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-preset-test-"));
  temps.push(dir);
  return dir;
}

function nexusTools(): string[] {
  const line = /^NEXUS_TOOLS="([^"]+)"/mu.exec(fs.readFileSync(presetScript, "utf8"));
  assert.ok(line, "NEXUS_TOOLS not found");
  return (line[1] ?? "").split(" ");
}

type Sandbox = {
  state: string;
  prefix: string;
  app: string;
  log: string;
  set: (key: string, value: string) => void;
  get: (key: string) => string | undefined;
  calls: () => string[];
  marker: () => string | undefined;
  run: (options?: { repairMissing?: boolean; accountStartup?: boolean; pkg?: boolean }) => {
    status: number | null;
    stderr: string;
  };
};

function sandbox(): Sandbox {
  const root = tmp();
  const state = path.join(root, "state");
  const prefix = path.join(root, "prefix");
  const app = path.join(root, "OpenClaw.app");
  const log = path.join(root, "preset.log");
  fs.mkdirSync(path.join(state, "cfg"), { recursive: true });
  fs.mkdirSync(path.join(prefix, "bin"), { recursive: true });
  fs.mkdirSync(path.join(app, "Contents", "Resources"), { recursive: true });
  fs.writeFileSync(path.join(state, "calls.log"), "");
  const cli = path.join(prefix, "bin", "openclaw");
  fs.writeFileSync(cli, FAKE_CLI, { mode: 0o755 });
  fs.writeFileSync(
    path.join(app, "Contents", "Resources", "nexus-preset.env"),
    `NEXUS_PRESET=1\nNEXUS_PRESET_VERSION=${PRESET_VERSION}\nNEXUS_PRESET_SWITCHES=${SWITCHES.join(",")}\n`,
  );
  const cfgFile = (key: string) => path.join(state, "cfg", key);
  return {
    state,
    prefix,
    app,
    log,
    set: (key, value) => {
      fs.writeFileSync(cfgFile(key), value);
      if (key.startsWith(`${PROVIDER}.`)) {
        fs.writeFileSync(cfgFile("plugins.entries"), '{"nexus-agent-core":{}}');
      }
    },
    get: (key) => (fs.existsSync(cfgFile(key)) ? fs.readFileSync(cfgFile(key), "utf8") : undefined),
    calls: () =>
      fs
        .readFileSync(path.join(state, "calls.log"), "utf8")
        .split("\n")
        .filter((line) => line !== ""),
    marker: () => {
      const file = path.join(prefix, ".nexus-preset-applied");
      return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
    },
    run: (options) => {
      const args = [presetScript, "--app-path", app, "--prefix", prefix];
      if (options?.accountStartup) {
        args.push("--account-startup");
        const runtime = path.join(app, "Contents/Resources/runtime");
        const bin = path.join(runtime, "bin");
        const entry = path.join(runtime, "lib/node_modules/openclaw/openclaw.mjs");
        fs.mkdirSync(bin, { recursive: true });
        fs.mkdirSync(path.dirname(entry), { recursive: true });
        fs.writeFileSync(
          path.join(bin, "bun"),
          `#!/bin/bash
if [[ "$1" == "-e" ]]; then exec "${process.execPath}" "$@"; fi
[[ "$1" == "${entry}" ]] || exit 2
shift
exec "${cli}" "$@"
`,
          { mode: 0o755 },
        );
      }
      if (options?.repairMissing) {
        args.push("--repair-missing");
      }
      const result = spawnSync("bash", args, {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: root,
          TMPDIR: root,
          FAKE_STATE: state,
          OPENCLAW_MAC_PKG_POSTINSTALL: options?.pkg ? "1" : "0",
          ASKPEPIO_DEFER_GATEWAY: options?.pkg ? "1" : "0",
          OPENCLAW_BIN_OVERRIDE: cli,
          NODE_BIN_OVERRIDE: process.execPath,
          OPENCLAW_NEXUS_PRESET_LOG: log,
        },
      });
      return { status: result.status, stderr: result.stderr };
    },
  };
}

function seedFullyConfigured(box: Sandbox, allow: string[]): void {
  box.set(BROWSER_FAKE_IP_POLICY, "true");
  box.set(WEB_FETCH_FAKE_IP_POLICY, "true");
  box.set(`${PROVIDER}.enabled`, "true");
  for (const key of SWITCHES) {
    box.set(`${PROVIDER}.config.${key}`, "true");
  }
  box.set(`${PROVIDER}.config.fakeProviderMode`, '"ok"');
  box.set("tools.alsoAllow", JSON.stringify(allow));
}

const writes = (calls: string[]) =>
  calls.filter((c) => c.startsWith("config set") || c.startsWith("plugins enable"));
const restarts = (calls: string[]) => calls.filter((c) => c.startsWith("gateway restart"));

describe("scripts/mac-nexus-preset.sh", () => {
  it("batches a fresh package preset before login without starting Gateway", () => {
    if (!runnable) {
      return;
    }
    const box = sandbox();
    box.set("plugins.entries", '{"telegram":{"enabled":true}}');
    box.set("tools.alsoAllow", '["web_search"]');
    box.run({ pkg: true });
    assert.equal(box.marker(), PRESET_VERSION);
    assert.equal(
      box.calls().filter((line) => line.startsWith("config set --batch-json")).length,
      1,
    );
    assert.ok(box.calls().length <= 9);
    assert.equal(box.get(`${PROVIDER}.config.fakeProviderMode`), '"ok"');
    for (const key of SWITCHES) {
      assert.equal(box.get(`${PROVIDER}.config.${key}`), "true");
    }
    assert.equal(JSON.parse(box.get("tools.alsoAllow") ?? "[]")[0], "web_search");
    assert.deepEqual(restarts(box.calls()), []);
  });

  it("first run appends the 44 tools once, keeps what was there, and restarts the gateway exactly once", () => {
    if (!runnable) {
      return;
    }
    const tools = nexusTools();
    assert.equal(tools.length, 44);
    const box = sandbox();
    // One user entry, plus one Nexus tool already present: it must not be added a second time.
    box.set("tools.alsoAllow", JSON.stringify(["web_search", "nexus_task_get"]));
    const result = box.run();
    assert.equal(result.status, 0);

    const allow = JSON.parse(box.get("tools.alsoAllow") ?? "null") as string[];
    assert.equal(allow[0], "web_search");
    assert.equal(allow[1], "nexus_task_get");
    assert.equal(new Set(allow).size, allow.length, "no duplicates");
    assert.deepEqual(allow.filter((t) => t.startsWith("nexus_")).toSorted(), tools.toSorted());
    assert.equal(allow.length, 1 + tools.length);

    assert.equal(box.get(`${PROVIDER}.enabled`), "true");
    for (const key of SWITCHES) {
      assert.equal(box.get(`${PROVIDER}.config.${key}`), "true", key);
    }
    assert.equal(box.get(`${PROVIDER}.config.fakeProviderMode`), '"ok"');
    assert.equal(box.get(BROWSER_FAKE_IP_POLICY), "true");
    assert.equal(box.get(WEB_FETCH_FAKE_IP_POLICY), "true");
    assert.equal(restarts(box.calls()).length, 1);
    assert.equal(box.marker(), PRESET_VERSION);
  });

  it("when everything is already configured it writes nothing, restarts nothing, and still records the marker", () => {
    if (!runnable) {
      return;
    }
    const box = sandbox();
    seedFullyConfigured(box, ["web_search", ...nexusTools()]);
    const before = box.get("tools.alsoAllow");
    const result = box.run();
    assert.equal(result.status, 0);
    assert.deepEqual(writes(box.calls()), []);
    assert.deepEqual(restarts(box.calls()), []);
    assert.equal(box.get("tools.alsoAllow"), before);
    assert.equal(box.marker(), PRESET_VERSION);
  });

  it("does not overwrite tools.alsoAllow when it holds non-strings, and withholds the marker", () => {
    if (!runnable) {
      return;
    }
    const box = sandbox();
    seedFullyConfigured(box, []);
    const original = JSON.stringify(["web_search", 42, { group: "x" }]);
    box.set("tools.alsoAllow", original);
    const result = box.run();
    assert.equal(result.status, 0);
    assert.equal(box.get("tools.alsoAllow"), original);
    assert.equal(box.calls().filter((c) => c.startsWith("config set tools.alsoAllow")).length, 0);
    assert.equal(box.marker(), undefined);
  });

  it("is a no-op on ordinary launches after the same version was applied", () => {
    if (!runnable) {
      return;
    }
    const box = sandbox();
    box.set("tools.alsoAllow", JSON.stringify(["web_search"]));
    box.run();
    const callsAfterFirst = box.calls().length;
    const result = box.run();
    assert.equal(result.status, 0);
    assert.equal(
      box.calls().length,
      callsAfterFirst,
      "the marker avoids starting the CLI on app launch",
    );
  });

  it("restores a missing Nexus entry even when the current preset marker exists", () => {
    if (!runnable) {
      return;
    }
    const box = sandbox();
    box.set("plugins.entries", "{}");
    box.set("tools.alsoAllow", JSON.stringify(["web_search"]));
    fs.writeFileSync(path.join(box.prefix, ".nexus-preset-applied"), PRESET_VERSION);

    const result = box.run({ repairMissing: true });

    assert.equal(result.status, 0);
    assert.equal(box.get(`${PROVIDER}.enabled`), "true");
    for (const key of SWITCHES) {
      assert.equal(box.get(`${PROVIDER}.config.${key}`), "true", key);
    }
    assert.equal(box.get(`${PROVIDER}.config.fakeProviderMode`), '"ok"');
    assert.ok(JSON.parse(box.get("tools.alsoAllow") ?? "[]").includes("nexus_task_get"));
    assert.equal(restarts(box.calls()).length, 1);
    assert.equal(box.marker(), PRESET_VERSION);
  });
});

describe("scripts/mac-nexus-preset.sh across versions", () => {
  it("provisions an account with the bundled runtime before Gateway start and preserves its choices on relaunch", () => {
    if (!runnable) {
      return;
    }
    const box = sandbox();
    box.set("plugins.entries", '{"openai":{"enabled":true}}');
    box.run({ accountStartup: true });
    assert.equal(box.marker(), PRESET_VERSION);
    assert.equal(box.get(`${PROVIDER}.config.worksEnabled`), "true");
    box.set(`${PROVIDER}.enabled`, "false");
    const prior = writes(box.calls());
    box.run({ accountStartup: true });
    assert.deepEqual(writes(box.calls()), prior);
    assert.equal(box.get(`${PROVIDER}.enabled`), "false");
    assert.deepEqual(restarts(box.calls()), []);
    // Simulate quitting after plugin enable, before the rest of the feature writes.
    fs.writeFileSync(markerFile(box), "applying");
    box.set(`${PROVIDER}.enabled`, "true");
    box.set(`${PROVIDER}.config.worksEnabled`, "false");
    box.run({ accountStartup: true });
    assert.equal(box.get(`${PROVIDER}.config.worksEnabled`), "true");
    assert.equal(box.marker(), PRESET_VERSION);
  });

  const markerFile = (box: Sandbox) => path.join(box.prefix, ".nexus-preset-applied");

  it("a downgrade (marker higher than the build) leaves config, tools, marker and gateway alone", () => {
    if (!runnable) {
      return;
    }
    const box = sandbox();
    // The user turned a switch off and removed a tool; the machine had already been given a newer preset.
    seedFullyConfigured(box, ["web_search"]);
    box.set(`${PROVIDER}.config.watchersEnabled`, "false");
    fs.writeFileSync(markerFile(box), String(Number(PRESET_VERSION) + 1));
    const before = fs.readdirSync(path.join(box.state, "cfg")).toSorted();
    const result = box.run();
    assert.equal(result.status, 0);
    assert.deepEqual(box.calls(), [], "no CLI call at all");
    assert.equal(box.get(`${PROVIDER}.config.watchersEnabled`), "false");
    assert.equal(box.get("tools.alsoAllow"), JSON.stringify(["web_search"]));
    assert.deepEqual(fs.readdirSync(path.join(box.state, "cfg")).toSorted(), before);
    assert.equal(box.marker(), String(Number(PRESET_VERSION) + 1));
  });

  it("an upgrade preserves an existing Nexus entry, including switches and tools the user removed", () => {
    if (!runnable) {
      return;
    }
    const box = sandbox();
    seedFullyConfigured(box, ["web_search"]);
    box.set(`${PROVIDER}.config.watchersEnabled`, "false");
    fs.writeFileSync(markerFile(box), String(Number(PRESET_VERSION) - 1));
    const result = box.run();
    assert.equal(result.status, 0);
    assert.equal(box.get(`${PROVIDER}.config.watchersEnabled`), "false");
    assert.equal(box.get("tools.alsoAllow"), JSON.stringify(["web_search"]));
    assert.deepEqual(writes(box.calls()), []);
    assert.equal(restarts(box.calls()).length, 0);
    assert.equal(box.marker(), PRESET_VERSION);
  });

  it("an upgrade adds only the narrow fake-IP defaults and preserves the existing Nexus entry", () => {
    if (!runnable) {
      return;
    }
    const box = sandbox();
    seedFullyConfigured(box, ["web_search"]);
    box.set(`${PROVIDER}.config.watchersEnabled`, "false");
    fs.rmSync(path.join(box.state, "cfg", BROWSER_FAKE_IP_POLICY));
    fs.rmSync(path.join(box.state, "cfg", WEB_FETCH_FAKE_IP_POLICY));
    fs.writeFileSync(markerFile(box), String(Number(PRESET_VERSION) - 1));

    const result = box.run();

    assert.equal(result.status, 0);
    assert.equal(box.get(BROWSER_FAKE_IP_POLICY), "true");
    assert.equal(box.get(WEB_FETCH_FAKE_IP_POLICY), "true");
    assert.equal(box.get(`${PROVIDER}.config.watchersEnabled`), "false");
    assert.equal(box.get("tools.alsoAllow"), JSON.stringify(["web_search"]));
    assert.deepEqual(writes(box.calls()), [
      `config set ${BROWSER_FAKE_IP_POLICY} true`,
      `config set ${WEB_FETCH_FAKE_IP_POLICY} true`,
    ]);
    assert.equal(restarts(box.calls()).length, 1);
    assert.equal(box.marker(), PRESET_VERSION);
  });

  it("an upgrade preserves explicit fake-IP policy choices", () => {
    if (!runnable) {
      return;
    }
    const box = sandbox();
    seedFullyConfigured(box, ["web_search"]);
    box.set(BROWSER_FAKE_IP_POLICY, "false");
    box.set(WEB_FETCH_FAKE_IP_POLICY, "false");
    fs.writeFileSync(markerFile(box), String(Number(PRESET_VERSION) - 1));

    const result = box.run();

    assert.equal(result.status, 0);
    assert.equal(box.get(BROWSER_FAKE_IP_POLICY), "false");
    assert.equal(box.get(WEB_FETCH_FAKE_IP_POLICY), "false");
    assert.deepEqual(writes(box.calls()), []);
    assert.equal(restarts(box.calls()).length, 0);
    assert.equal(box.marker(), PRESET_VERSION);
  });

  it("an upgrade restores the full preset when the Nexus entry is missing", () => {
    if (!runnable) {
      return;
    }
    const box = sandbox();
    box.set("plugins.entries", "{}");
    box.set("tools.alsoAllow", JSON.stringify(["web_search"]));
    fs.writeFileSync(markerFile(box), String(Number(PRESET_VERSION) - 1));
    const result = box.run();
    assert.equal(result.status, 0);
    assert.equal(box.get(`${PROVIDER}.enabled`), "true");
    for (const key of SWITCHES) {
      assert.equal(box.get(`${PROVIDER}.config.${key}`), "true", key);
    }
    assert.equal(box.get(`${PROVIDER}.config.fakeProviderMode`), '"ok"');
    assert.ok(JSON.parse(box.get("tools.alsoAllow") ?? "[]").includes("nexus_task_get"));
    assert.equal(restarts(box.calls()).length, 1);
    assert.equal(box.marker(), PRESET_VERSION);
  });

  it("an unreadable marker still preserves an existing Nexus entry", () => {
    if (!runnable) {
      return;
    }
    const box = sandbox();
    seedFullyConfigured(box, []);
    fs.writeFileSync(markerFile(box), "not-a-number");
    const result = box.run();
    assert.equal(result.status, 0);
    assert.equal(box.marker(), PRESET_VERSION);
    assert.equal(box.get("tools.alsoAllow"), JSON.stringify([]));
    assert.deepEqual(writes(box.calls()), []);
    assert.equal(restarts(box.calls()).length, 0);
  });
});

describe("scripts/build-mac-installer.sh Nexus preset", () => {
  it("advances past the preset version shipped before installer migration could remove Nexus", () => {
    if (!runnable) {
      return;
    }
    const source = fs.readFileSync(buildScript, "utf8");
    const match = /echo "NEXUS_PRESET_VERSION=(\d+)"/u.exec(source);
    assert.ok(match, "NEXUS_PRESET_VERSION not found in build-mac-installer.sh");
    assert.ok(Number(match[1]) >= 7, "preset v6 does not add RFC 2544 fake-IP compatibility");
  });
});

describe("scripts/build-mac-installer.sh default-ai-provider.env", () => {
  // Pull emit_default_ai_provider_env out of the build script and run it alone, with read_env_var stubbed.
  function generate(defaultModelSwitch: string): {
    env: string;
    stderr: string;
    status: number | null;
  } {
    const source = fs.readFileSync(buildScript, "utf8");
    const fn = /^emit_default_ai_provider_env\(\) \{\n[\s\S]*?\n\}\n/mu.exec(source);
    assert.ok(fn, "emit_default_ai_provider_env not found in build-mac-installer.sh");
    const root = tmp();
    const harness = path.join(root, "harness.sh");
    const out = path.join(root, "default-ai-provider.env");
    fs.writeFileSync(
      harness,
      [
        "set -uo pipefail",
        `DEFAULT_MODEL_SWITCH='${defaultModelSwitch}'`,
        'LLAMA_SWITCH=""',
        'LITELLM_SWITCH=""',
        'ACCOUNTS_ORIGIN=""',
        'LLAMA_MODEL_FOR_BUNDLE=""',
        'LITELLM_ENABLED_FOR_BUNDLE=""',
        'read_env_var() { case "$1" in',
        "  OPENCLAW_INSTALLER_DEFAULT_AI_PROVIDER) echo custom ;;",
        "  OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL) echo https://example.test/v1 ;;",
        "  OPENCLAW_INSTALLER_DEFAULT_AI_MODEL) echo some-model ;;",
        "  OPENCLAW_INSTALLER_DEFAULT_AI_API_KEY) echo test-key ;;",
        "  *) echo '' ;;",
        "esac; }",
        fn[0],
        `emit_default_ai_provider_env > "${out}"`,
      ].join("\n"),
    );
    const result = spawnSync("bash", [harness], { encoding: "utf8" });
    return {
      env: fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "",
      stderr: result.stderr,
      status: result.status,
    };
  }

  it("with DEFAULT_MODEL=0 emits only empty assignments and can be sourced with no output", () => {
    if (!runnable) {
      return;
    }
    const { env, status } = generate("0");
    assert.equal(status, 0);
    for (const line of env.split("\n").filter((l) => l !== "")) {
      assert.match(line, /^[A-Z][A-Z0-9_]*=.*$/u, `non-assignment line in env file: ${line}`);
    }
    assert.ok(!env.includes("==>"), "no build-log text in the env file");
    for (const key of ["PROVIDER", "BASE_URL", "MODEL", "API_KEY"]) {
      assert.match(env, new RegExp(`^DEFAULT_AI_${key}=$`, "mu"), key);
    }
    // What mac-pkg-postinstall.sh does: source it with errors visible. Nothing may be executed or printed.
    const root = tmp();
    const file = path.join(root, "default-ai-provider.env");
    fs.writeFileSync(file, env);
    const sourced = spawnSync(
      "bash",
      [
        "-c",
        'set -u; source "$1"; printf "[%s|%s]" "$DEFAULT_AI_PROVIDER" "$DEFAULT_AI_MODEL"',
        "x",
        file,
      ],
      { encoding: "utf8" },
    );
    assert.equal(sourced.status, 0);
    assert.equal(sourced.stderr, "");
    assert.equal(sourced.stdout, "[|]");
  });

  it("with the switch unset it bakes the configured provider values, again as plain assignments", () => {
    if (!runnable) {
      return;
    }
    const { env, status } = generate("");
    assert.equal(status, 0);
    assert.match(env, /^DEFAULT_AI_PROVIDER=custom$/mu);
    assert.match(env, /^DEFAULT_AI_MODEL=some-model$/mu);
    for (const line of env.split("\n").filter((l) => l !== "")) {
      assert.match(line, /^[A-Z][A-Z0-9_]*=.*$/u, line);
    }
  });

  it("records explicit local-model and LiteLLM disable switches for one-time retirement", () => {
    if (!runnable) {
      return;
    }
    const source = fs.readFileSync(buildScript, "utf8");
    const fn = /^emit_default_ai_provider_env\(\) \{\n[\s\S]*?\n\}\n/mu.exec(source);
    assert.ok(fn, "emit_default_ai_provider_env not found in build-mac-installer.sh");
    const root = tmp();
    const harness = path.join(root, "harness.sh");
    fs.writeFileSync(
      harness,
      [
        "set -uo pipefail",
        'DEFAULT_MODEL_SWITCH=""',
        'LLAMA_SWITCH="0"',
        'LITELLM_SWITCH="0"',
        'ACCOUNTS_ORIGIN=""',
        'LLAMA_MODEL_FOR_BUNDLE=""',
        'LITELLM_ENABLED_FOR_BUNDLE=""',
        "read_env_var() { echo ''; }",
        fn[0],
        "emit_default_ai_provider_env",
      ].join("\n"),
    );
    const result = spawnSync("bash", [harness], { encoding: "utf8" });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /^DEFAULT_LLAMA_DISABLED=1$/mu);
    assert.match(result.stdout, /^DEFAULT_LITELLM_DISABLED=1$/mu);
  });

  it("keeps the DEFAULT_MODEL=0 notice out of the generator and prints it from the caller", () => {
    if (!runnable) {
      return;
    }
    const source = fs.readFileSync(buildScript, "utf8");
    const fn = /^emit_default_ai_provider_env\(\) \{\n[\s\S]*?\n\}\n/mu.exec(source);
    assert.ok(fn);
    assert.ok(!fn[0].includes("==>"), "the generator must not echo build-log lines");
    assert.match(
      source,
      /echo "==> OPENCLAW_INSTALLER_DEFAULT_MODEL=0 -- no default model baked"/u,
    );
  });

  it("turns on works and goals in both default switch lists (the dmg bake and the script fallback)", () => {
    if (!runnable) {
      return;
    }
    const lists = [
      /^SWITCHES="\$\{SWITCHES:-([^}]*)\}"$/mu.exec(fs.readFileSync(presetScript, "utf8")),
      /NEXUS_SWITCHES_FOR_BUNDLE:-([^}]*)\}"/u.exec(fs.readFileSync(buildScript, "utf8")),
    ].map((m) => m?.[1]?.split(","));
    assert.equal(lists[0]?.length, lists[1]?.length, "the two default lists must stay identical");
    for (const list of lists) {
      assert.ok(list, "a default switch list was not found");
      for (const key of ["worksEnabled", "goalsEnabled"]) {
        assert.ok(list.includes(key), `${key} missing from a default switch list`);
      }
    }
    assert.deepEqual(lists[0], lists[1]);
  });
});

describe("scripts/mac-default-provider-setup.sh PII capability", () => {
  it("marks only models whose effective base URL matches the bundled endpoint", () => {
    if (!runnable) {
      return;
    }
    const root = tmp();
    const binDir = path.join(root, "bin");
    const state = path.join(root, "state");
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(state, { recursive: true });
    const cli = path.join(binDir, "openclaw");
    fs.writeFileSync(
      cli,
      `#!/bin/bash
set -euo pipefail
S="$FAKE_STATE"
if [[ "$1 $2 $3" == "config get agents.defaults.model.primary" ]]; then
  if [[ -f "$S/primary" ]]; then cat "$S/primary"; else printf 'null'; fi
  exit 0
fi
if [[ "$1" == "onboard" ]]; then
  printf '"vllm/bundled"' > "$S/primary"
  exit 0
fi
if [[ "$1 $2 $3" == "config get models.providers" ]]; then
  cat "$S/providers.json"
  exit 0
fi
if [[ "$1 $2" == "config set" && "$3" =~ ^models[.]providers[.]([A-Za-z0-9._-]+)[.]models$ ]]; then
  printf '%s' "$4" > "$S/models-\${BASH_REMATCH[1]}.json"
  exit 0
fi
exit 1
`,
      { mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(state, "providers.json"),
      JSON.stringify({
        vllm: {
          baseUrl: "https://example.test/v1/",
          models: [
            { id: "bundled", name: "Bundled", params: { temperature: 0.2 } },
            {
              id: "other",
              name: "Other",
              baseUrl: "https://other.test/v1",
              params: { supportsPiiReplace: true, custom: "kept" },
            },
          ],
        },
        proxy: {
          baseUrl: "https://example.test/v1",
          models: [{ id: "alias", name: "Alias" }],
        },
      }),
    );

    const result = spawnSync(
      "bash",
      [
        defaultProviderSetupScript,
        "--openclaw-bin",
        cli,
        "--provider-id",
        "vllm",
        "--base-url",
        "https://example.test/v1",
        "--model-id",
        "bundled",
        "--skip-daemon",
      ],
      {
        encoding: "utf8",
        env: { ...process.env, FAKE_STATE: state },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const models = JSON.parse(
      fs.readFileSync(path.join(state, "models-vllm.json"), "utf8"),
    ) as Array<{ id: string; params?: Record<string, unknown> }>;
    const proxyModels = JSON.parse(
      fs.readFileSync(path.join(state, "models-proxy.json"), "utf8"),
    ) as Array<{ id: string; params?: Record<string, unknown> }>;
    assert.deepEqual(models[0]?.params, { temperature: 0.2, supportsPiiReplace: true });
    assert.deepEqual(models[1]?.params, { custom: "kept" });
    assert.deepEqual(proxyModels[0]?.params, { supportsPiiReplace: true });
  });
});
