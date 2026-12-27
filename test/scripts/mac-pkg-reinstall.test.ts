import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";

const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
it.skipIf(process.platform !== "darwin").each([
  ["first install", false, "local", "fresh", 0, false],
  ["old preferences only", false, "local", "prefs", 0, false],
  ["app only", true, "local", "owned", 1, true],
  ["deleted profile", false, "local", "owned", 0, false],
  ["loaded without plist", false, "local", "live", 0, false],
  ["different loaded service", false, "local", "mismatch", 0, true],
  ["legacy label", false, "local", "legacy", 0, false],
  ["foreign service", false, "local", "foreign", 0, true],
  ["remote owner", false, "remote", "owned", 1, true],
] as const)(
  "reinstall with retained macOS preferences: %s",
  (_, existing, mode, kind, seen, keep) => {
    const home = mkdtempSync(join(tmpdir(), "pkg home-"));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const root = join(home, ".askpepio");
    if (existing) {
      mkdirSync(root);
      writeFileSync(join(root, "openclaw.json"), "{}");
    }
    mkdirSync(join(home, "Library/LaunchAgents"), { recursive: true });
    mkdirSync(join(home, "Contents/Resources"), { recursive: true });
    writeFileSync(
      join(home, "Contents/Resources/askpepio-accounts.url"),
      "https://accounts.example.invalid",
    );
    const label = kind === "legacy" ? "ai.pepio.nexus" : "ai.pepio";
    const plist = join(home, "Library/LaunchAgents/" + label + ".plist");
    const other = join(home, ".askpepio-ap-second");
    mkdirSync(other);
    writeFileSync(join(other, "openclaw.json"), "second");
    const xml = `<plist version="1.0"><dict>
  <key>Label</key><string>ai.pepio</string>
  <key>WorkingDirectory</key><string>${root}</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string>
  <string>${root}/service-env/ai.pepio-env-wrapper.sh</string>
  <string>${root}/service-env/ai.pepio.env</string>
  <string>${kind !== "foreign" ? root + "/tools/node/bin/node" : "/opt/custom"}</string>
  <string>${root}/tools/node/lib/node_modules/openclaw/dist/index.js</string>
  <string>gateway</string></array></dict></plist>`;
    const hasPlist = !["live", "prefs", "fresh"].includes(kind);
    if (hasPlist) {
      writeFileSync(plist, xml.replaceAll("ai.pepio", label));
    }
    mkdirSync(join(home, "scripts/lib"), { recursive: true });
    writeFileSync(
      join(home, "scripts/lib/mac-installer-reinstall.sh"),
      readFileSync("scripts/lib/mac-installer-reinstall.sh", "utf8").replaceAll(
        "/bin/launchctl",
        "fake_launchctl",
      ),
    );
    const result = spawnSync(
      "/bin/bash",
      [
        "-c",
        `
set -eu
log(){ echo "$*"; }
fake_launchctl(){
  if [[ "$1" == bootout ]]; then echo "bootout $2"; return 0; fi
  if [[ "$2" == gui/123/ai.pepio && ( "${kind}" == live || "${kind}" == mismatch ) ]]; then
    printf '\\targuments = {\\n'
    printf '\\t\\t%s\\n' /bin/sh "$PREFIX/service-env/ai.pepio-env-wrapper.sh" "$PREFIX/service-env/ai.pepio.env" "$PREFIX/tools/node/bin/node" "$PREFIX/tools/node/lib/node_modules/openclaw/dist/index.js" gateway --port 43384
    printf '\\t}\\n'
    return 0
  fi
  echo "Could not find service \\"\${2##*/}\\""; return 113
}
fixture_defaults(){
  if [[ "${kind}" == fresh || ( "${kind}" == prefs && "$3" == gatewayNodeResumeCommand ) ]]; then return 1; fi
  case "$3" in openclaw.connectionMode) echo ${mode};; *) echo 1;; esac
}
export -f fixture_defaults
run_as_console_user(){
  if [[ "$1" == /usr/bin/defaults ]]; then shift; fixture_defaults "$@"; else "$@"; fi
}
SCRIPT_DIR="$CONSOLE_HOME/scripts" APP_PATH="$CONSOLE_HOME" APP_PROFILE=nexus PRODUCT_IDENTITY_PREFIX=ai.pepio
PREFIX="$CONSOLE_HOME/.askpepio" APP_DEFAULTS_DOMAIN=fixture GATEWAY_SERVICE_LABEL=ai.pepio LEGACY_GATEWAY_SERVICE_LABEL=ai.pepio.nexus CONSOLE_UID=123
${script.slice(script.indexOf("# Classify before migration"), script.indexOf("prior_nexus_gateway_service_owned()"))}
echo skipImport=\${SKIP_LEGACY_IMPORT:-0}
mkdir -p "$PREFIX"
APPLY_DEFAULT_PROVIDER=0 AI_BASE_URL=https://models.invalid AI_MODEL=""
${script.slice(script.indexOf("ONBOARD_ARGS=("), script.indexOf("default_provider_auth_binding_ready()")).replaceAll("/usr/bin/defaults", "fixture_defaults")}
echo seen=$ONBOARDING_ALREADY_COMPLETED
`,
      ],
      { encoding: "utf8", env: { ...process.env, CONSOLE_HOME: home } },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("seen=" + seen);
    expect(result.stdout).toContain("skipImport=" + (existing || kind === "fresh" ? 0 : 1));
    expect(result.stdout.includes("bootout gui/123/ai.pepio")).toBe(kind === "live");
    expect(readFileSync(join(other, "openclaw.json"), "utf8")).toBe("second");
    if (!keep && hasPlist) {
      const backup = readdirSync(join(home, "Library")).find((name) =>
        name.startsWith("AskPepio-Recovery."),
      );
      expect(readFileSync(join(home, "Library", backup ?? "", label + ".plist"), "utf8")).toBe(
        xml.replaceAll("ai.pepio", label),
      );
    }
    expect(existsSync(plist)).toBe(keep);
    if (keep) {
      expect(readFileSync(plist, "utf8")).toBe(xml);
    }
  },
);
