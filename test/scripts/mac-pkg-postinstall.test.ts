import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

describe("scripts/mac-pkg-postinstall.sh", () => {
  it("writes Ask Pepio and OpenClaw installer diagnostics to separate logs", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const appSelection = script.indexOf('APP_PATH="$INSTALL_LOCATION/AskPepio.app"');
    const askPepioLog = script.indexOf(
      'LOG_FILE="/var/log/askpepio-installer-postinstall.log"',
      appSelection,
    );
    const openClawLog = script.indexOf(
      'LOG_FILE="/var/log/openclaw-installer-postinstall.log"',
      askPepioLog,
    );

    expect(appSelection).toBeGreaterThanOrEqual(0);
    expect(askPepioLog).toBeGreaterThan(appSelection);
    expect(openClawLog).toBeGreaterThan(askPepioLog);
  });

  it("installs Ask Pepio services with branded gateway and preset log names", () => {
    const postinstall = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const preset = readFileSync("scripts/mac-nexus-preset.sh", "utf8");

    expect(postinstall).toContain(
      "PRODUCT_GATEWAY_LOG_PREFIX=\"gateway-$(printf '%s' \"$PRODUCT_FILE_NAME\" | /usr/bin/tr '[:upper:]' '[:lower:]')\"",
    );
    expect(postinstall).toContain('if [[ "$PRODUCT_FILE_NAME" != "OpenClaw" ]]');
    expect(postinstall).toContain('OPENCLAW_LOG_PREFIX="$PRODUCT_GATEWAY_LOG_PREFIX"');
    expect(preset).toContain("/askpepio-preset.log");
    expect(preset).not.toContain("/nexus-preset.log");
  });

  it("migrates legacy Nexus state inside the Ask Pepio package", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const migration = script.indexOf('if [[ "$PRODUCT_IDENTITY_PREFIX" == "ai.pepio"');
    const upstreamMigration = script.indexOf(
      'if [[ "$PRODUCT_IDENTITY_PREFIX" == "ai.openclaw"',
      migration,
    );
    const block = script.slice(migration, upstreamMigration);

    expect(migration).toBeGreaterThanOrEqual(0);
    expect(block).toContain('if [[ -d "$CONSOLE_HOME/.openclaw-nexus" ]]');
    expect(block).toContain('elif [[ -f "$CONSOLE_HOME/.openclaw/.nexus-preset-applied" ]]');
    expect(block.indexOf(".openclaw-nexus")).toBeLessThan(block.indexOf(".nexus-preset-applied"));
    expect(block).toContain('--source-policy "$SOURCE_POLICY"');
    expect(block).toContain('SOURCE_GATEWAY_LABEL="ai.openclaw.nexus"');
    expect(block).toContain('SOURCE_GATEWAY_LABEL="ai.openclaw.gateway"');
    expect(block).not.toContain("rm -");
  });

  it("repairs legacy paths only when an Ask Pepio migration predates version 5", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    expect(script).toContain(`grep -Eq '"version"[[:space:]]*:[[:space:]]*5([,}[:space:]]|$)'`);
    const repairStart = script.indexOf(
      "# Repair active paths retained by an earlier Ask Pepio migration.",
    );
    const repairEnd = script.indexOf("# Upgrade over an existing install", repairStart);
    const repair = script.slice(repairStart, repairEnd);

    expect(repairStart).toBeGreaterThanOrEqual(0);
    expect(repairEnd).toBeGreaterThan(repairStart);
    expect(repair).toContain('if [[ "$PRODUCT_IDENTITY_PREFIX" == "ai.pepio"');
    expect(repair).toContain('ASKPEPIO_PATH_REPAIR_REQUIRED" == "1"');
    expect(repair).toContain('-f "$PREFIX/.nexus-profile-migration.json"');
    expect(repair).toContain("--source-policy explicit");
    expect(repair).toContain('"status":"target_repaired"');
  });

  it.each([
    ["false", "0", "0"],
    ["false", "1", "1"],
    ["true", "0", "1"],
    ["legacy", "0", "1"],
  ])("handles plugin decision %s after import flag %s", (decision, imported, expected) => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const start = script.indexOf('  if [[ "$ASKPEPIO_PATH_REPAIR_STATUS"');
    const end = script.indexOf('  log "[install] phase=paths', start);
    const result = spawnSync(
      "/bin/bash",
      [
        "-eu",
        "-c",
        ["log() { :; }", script.slice(start, end), 'echo "$ASKPEPIO_PLUGIN_REPAIR_REQUIRED"'].join(
          "\n",
        ),
      ],
      {
        encoding: "utf8",
        env: {
          ASKPEPIO_PATH_REPAIR_STATUS: "0",
          ASKPEPIO_PLUGIN_REPAIR_REQUIRED: imported,
          ASKPEPIO_PATH_REPAIR_OUTPUT: JSON.stringify({
            status: "target_repaired",
            requiresPluginRepair: decision === "legacy" ? undefined : decision === "true",
          }),
        },
      },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(expected);
  });

  it("uses the complete app runtime for first installs and runtime replacements", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    expect(script).toContain(
      'PREPARED_CLI_PACKAGE="$APP_PATH/Contents/Resources/runtime/lib/node_modules/openclaw"',
    );
    expect(script).toContain('OPENCLAW_PREPARED_PACKAGE_DIR="$PREPARED_CLI_PACKAGE"');
    const stage = script.indexOf(
      'if [[ "$REUSE_INSTALLED_RUNTIME" != "1" ]] && ! stage_previous_runtime',
    );
    const preparedInstall = script.indexOf('OPENCLAW_PREPARED_PACKAGE_DIR="$PREPARED_CLI_PACKAGE"');
    const rollback = script.indexOf("if restore_previous_runtime; then", preparedInstall);
    expect(stage).toBeGreaterThanOrEqual(0);
    expect(preparedInstall).toBeGreaterThan(stage);
    expect(rollback).toBeGreaterThan(preparedInstall);
  });

  it("uses the repository-pinned packer for the bundled installer CLI", () => {
    const script = readFileSync("scripts/build-mac-installer.sh", "utf8");
    const pack = script.indexOf("node scripts/package-openclaw-for-docker.mjs");
    const end = script.indexOf("--output-name", pack);

    expect(pack).toBeGreaterThanOrEqual(0);
    expect(script.slice(pack, end)).toContain("--pnpm-pack");
  });

  it("stamps only Nexus preset builds with the isolated app profile", () => {
    const script = readFileSync("scripts/build-mac-installer.sh", "utf8");
    const preset = script.indexOf('if [[ "$NEXUS_PRESET_FOR_BUNDLE" == "1" ]]');
    const nonPreset = script.indexOf("Nexus stays off in this build", preset);

    expect(preset).toBeGreaterThanOrEqual(0);
    expect(nonPreset).toBeGreaterThan(preset);
    expect(script.slice(preset, nonPreset)).toContain(
      '/usr/libexec/PlistBuddy -c "Add :OpenClawDefaultProfile string nexus"',
    );
    expect(script.slice(0, preset)).toContain("Delete :OpenClawDefaultProfile");
  });

  it("delegates the post-mutation app signature to the shared macOS signer", () => {
    const script = readFileSync("scripts/build-mac-installer.sh", "utf8");
    const signing = script.indexOf('echo "==> Re-signing $APP with: $IDENTITY"');
    const notarization = script.indexOf("# Notarization (NOTARIZE=1 only", signing);

    expect(signing).toBeGreaterThanOrEqual(0);
    expect(notarization).toBeGreaterThan(signing);
    const signingBlock = script.slice(signing, notarization);
    expect(signingBlock).toContain(
      'SIGN_IDENTITY="$IDENTITY" "$ROOT_DIR/scripts/codesign-mac-app.sh" "$APP"',
    );
    expect(signingBlock).not.toContain("codesign --force --deep");
  });

  it("uses the app's bundled profile for state, service, defaults, and CLI children", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const profileRead = script.indexOf("Print :OpenClawDefaultProfile");
    const prefix = script.indexOf('PREFIX="$CONSOLE_HOME/.openclaw-${APP_PROFILE}"', profileRead);

    expect(profileRead).toBeGreaterThanOrEqual(0);
    expect(prefix).toBeGreaterThan(profileRead);
    expect(script).toContain('export OPENCLAW_PROFILE="$APP_PROFILE"');
    expect(script).toContain('GATEWAY_SERVICE_LABEL="$PRODUCT_IDENTITY_PREFIX"');
    expect(script).toContain(
      'LEGACY_GATEWAY_SERVICE_LABEL="${PRODUCT_IDENTITY_PREFIX}.${APP_PROFILE}"',
    );
    expect(script).toContain(
      'gateway_service_identity_matches \\\n      "$LEGACY_GATEWAY_SERVICE_PLIST" "$LEGACY_GATEWAY_SERVICE_LABEL" "$PREFIX"',
    );
    expect(script).toContain('launchctl bootout "$LEGACY_GATEWAY_SERVICE_TARGET"');
    expect(script).toContain(
      'APP_DEFAULTS_DOMAIN="${PRODUCT_IDENTITY_PREFIX}.mac.profile.${APP_PROFILE}"',
    );
    expect(script).toContain(
      'MIGRATION_SCRIPT="$APP_PATH/Contents/Resources/mac-nexus-profile-migrate.mjs"',
    );
    expect(script).toContain('-f "$PREFIX/.nexus-profile-migration.json"');
    expect(script).toContain(
      'log "WARN: existing Nexus profile browser-lock repair failed; browser startup may require manual lock cleanup."',
    );
    expect(script).toContain(
      'if [[ "$NEXUS_PROFILE_MIGRATION_REQUIRED" == "1" && "$NEXUS_PROFILE_MIGRATED" != "1" ]]',
    );
    expect(script).toContain("preserving the old state and leaving the new profile absent");
    expect(script).toContain("the Nexus profile migration resources are missing");
    expect(script).toContain("SOURCE_GATEWAY_INSTALLED=1");
    expect(script).toContain(
      'if [[ "$NEXUS_PROFILE_MIGRATED" != "1" && "$SOURCE_GATEWAY_WAS_LOADED" == "1"',
    );
    expect(script).toContain('"$SOURCE_OPENCLAW_BIN" gateway uninstall --json');
    expect(script).toContain('"$SOURCE_OPENCLAW_BIN" gateway install --json');
    expect(script).toContain("openclaw.connectionMode local");
    expect(script).not.toContain('defaults read "$BUNDLE_ID" "openclaw.connectionMode"');
  });

  it("only retires the default-profile LaunchAgent when its definition belongs to the prior Nexus state", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const ownershipFunction = script.indexOf("prior_nexus_gateway_service_owned() {");
    const migrationStart = script.indexOf("# Nexus builds moved from the shared default profile");
    const uninstall = script.indexOf('"$SOURCE_OPENCLAW_BIN" gateway uninstall --json');

    expect(ownershipFunction).toBeGreaterThanOrEqual(0);
    expect(ownershipFunction).toBeLessThan(migrationStart);
    expect(script.slice(ownershipFunction, migrationStart)).toContain("Print :WorkingDirectory");
    expect(script.slice(ownershipFunction, migrationStart)).toContain("Print :ProgramArguments");
    expect(script.slice(migrationStart, uninstall)).toContain(
      'prior_nexus_gateway_service_owned "$SOURCE_GATEWAY_PLIST" "$SOURCE_PREFIX"',
    );
    expect(script.slice(migrationStart, uninstall)).toContain(
      "belongs to another application; preserving it",
    );
  });

  it.runIf(process.platform === "darwin")(
    "classifies the prior Nexus LaunchAgent by its effective state root and command",
    () => {
      const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
      const functionStart = script.indexOf("prior_nexus_gateway_service_owned() {");
      const functionEnd = script.indexOf(
        "# Nexus builds moved from the shared default profile",
        functionStart,
      );
      const root = mkdtempSync(join(tmpdir(), "openclaw-nexus-launchagent-owner-"));
      const source = join(root, ".openclaw");
      const ownedPlist = join(root, "owned.plist");
      const foreignWorkingDirectoryPlist = join(root, "foreign-working-directory.plist");
      const foreignCommandPlist = join(root, "foreign-command.plist");
      const plist = (
        workingDirectory: string,
        commandRoot: string,
      ) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>ai.openclaw.gateway</string>
<key>WorkingDirectory</key><string>${workingDirectory}</string>
<key>ProgramArguments</key><array>
<string>${commandRoot}/tools/node-v24.22.1/bin/node</string>
<string>${commandRoot}/tools/node-v24.22.1/lib/node_modules/openclaw/dist/index.js</string>
<string>gateway</string><string>--port</string><string>18789</string>
</array></dict></plist>
`;
      writeFileSync(ownedPlist, plist(source, source));
      writeFileSync(foreignWorkingDirectoryPlist, plist(join(root, ".telyclaw"), source));
      writeFileSync(foreignCommandPlist, plist(source, join(root, ".telyclaw")));

      const harness = join(root, "classify.sh");
      writeFileSync(
        harness,
        [
          "#!/bin/bash",
          "set -uo pipefail",
          script.slice(functionStart, functionEnd),
          `prior_nexus_gateway_service_owned ${JSON.stringify(ownedPlist)} ${JSON.stringify(source)} 'program = ${source}/tools/node-v24.22.1/bin/node'`,
          `! prior_nexus_gateway_service_owned ${JSON.stringify(foreignWorkingDirectoryPlist)} ${JSON.stringify(source)}`,
          `! prior_nexus_gateway_service_owned ${JSON.stringify(foreignCommandPlist)} ${JSON.stringify(source)}`,
          `! prior_nexus_gateway_service_owned ${JSON.stringify(ownedPlist)} ${JSON.stringify(source)} 'program = ${join(root, ".telyclaw")}/bin/gateway'`,
        ].join("\n"),
      );

      const result = spawnSync("/bin/bash", [harness], { encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
    },
  );

  it.runIf(process.platform === "darwin")(
    "detects a branded Gateway whose persisted service environment still names the old label",
    () => {
      const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
      const functionStart = script.indexOf("gateway_service_identity_matches() {");
      const functionEnd = script.indexOf(
        'if [[ -n "$LEGACY_GATEWAY_SERVICE_LABEL" ]]',
        functionStart,
      );
      const root = mkdtempSync(join(tmpdir(), "askpepio-gateway-service-identity-"));
      const state = join(root, ".askpepio");
      const serviceEnvDir = join(state, "service-env");
      const expectedEnv = join(serviceEnvDir, "ai.pepio.env");
      const matchingPlist = join(root, "matching.plist");
      const stalePlist = join(root, "stale.plist");
      mkdirSync(serviceEnvDir, { recursive: true });
      writeFileSync(expectedEnv, "export OPENCLAW_LAUNCHD_LABEL='ai.pepio'\n");

      const plist = (envPath: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>ai.pepio</string>
<key>WorkingDirectory</key><string>${state}</string>
<key>StandardOutPath</key><string>${root}/Library/Logs/AskPepio/gateway-askpepio.log</string>
<key>StandardErrorPath</key><string>${root}/Library/Logs/AskPepio/gateway-askpepio.log</string>
<key>ProgramArguments</key><array>
<string>/bin/sh</string><string>${serviceEnvDir}/ai.pepio-env-wrapper.sh</string>
<string>${envPath}</string><string>${state}/tools/node/bin/node</string>
</array></dict></plist>
`;
      writeFileSync(matchingPlist, plist(expectedEnv));
      writeFileSync(stalePlist, plist(join(serviceEnvDir, "ai.openclaw.nexus.env")));

      expect(functionStart).toBeGreaterThanOrEqual(0);
      expect(functionEnd).toBeGreaterThan(functionStart);
      const harness = join(root, "classify.sh");
      writeFileSync(
        harness,
        [
          "#!/bin/bash",
          "set -euo pipefail",
          script.slice(functionStart, functionEnd),
          `CONSOLE_HOME=${JSON.stringify(root)} PRODUCT_IDENTITY_PREFIX=ai.pepio PRODUCT_LOG_DIRECTORY_NAME=AskPepio PRODUCT_GATEWAY_LOG_PREFIX=gateway-askpepio`,
          `gateway_service_logs_match ${JSON.stringify(matchingPlist)}`,
          `/usr/libexec/PlistBuddy -c "Set :StandardErrorPath /tmp/openclaw/gateway-nexus.log" ${JSON.stringify(matchingPlist)}`,
          `if gateway_service_logs_match ${JSON.stringify(matchingPlist)}; then exit 1; fi`,
          `gateway_service_identity_matches ${JSON.stringify(matchingPlist)} ai.pepio ${JSON.stringify(state)}`,
          `! gateway_service_identity_matches ${JSON.stringify(stalePlist)} ai.pepio ${JSON.stringify(state)}`,
          `printf "export OPENCLAW_LAUNCHD_LABEL='ai.openclaw.nexus'\\n" > ${JSON.stringify(expectedEnv)}`,
          `! gateway_service_identity_matches ${JSON.stringify(matchingPlist)} ai.pepio ${JSON.stringify(state)}`,
        ].join("\n"),
      );

      const result = spawnSync("/bin/bash", [harness], { encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
    },
  );

  it("keeps bundled plugins visible during offline database migration", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const migrationStart = script.indexOf("# Upgrade over an existing install");
    const migrationEnd = script.indexOf("# Default AI provider (optional)", migrationStart);
    const migration = script.slice(migrationStart, migrationEnd);

    expect(migration).toContain("OPENCLAW_SERVICE_REPAIR_POLICY=external");
    expect(migration).toContain(
      '"$OPENCLAW_BIN" doctor --fix --non-interactive --no-workspace-suggestions',
    );
    expect(migration).not.toContain("OPENCLAW_DISABLE_BUNDLED_PLUGINS");
  });

  it("backs up the canonical config before running installer migrations", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const migrationStart = script.indexOf("# Upgrade over an existing install");
    const migrationEnd = script.indexOf("# Default AI provider (optional)", migrationStart);
    const migration = script.slice(migrationStart, migrationEnd);
    const configBackup = migration.indexOf(
      'run_as_console_user /bin/cp -a "$PREFIX/openclaw.json" "$BACKUP_DIR/openclaw.json"',
    );
    const doctor = migration.indexOf(
      '"$OPENCLAW_BIN" doctor --fix --non-interactive --no-workspace-suggestions',
    );

    expect(configBackup).toBeGreaterThanOrEqual(0);
    expect(configBackup).toBeLessThan(doctor);
  });

  it("runs full Doctor only when the read-only migration preflight requires it", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const migrationStart = script.indexOf("# Upgrade over an existing install");
    const migrationEnd = script.indexOf("# Default AI provider (optional)", migrationStart);
    const migration = script.slice(migrationStart, migrationEnd);
    const preflight = migration.indexOf("doctor --lint --only core/doctor/state-schema --json");
    const doctor = migration.indexOf("doctor --fix --non-interactive", preflight);

    expect(preflight).toBeGreaterThanOrEqual(0);
    expect(doctor).toBeGreaterThan(preflight);
    expect(migration.slice(preflight, doctor)).toContain(
      '"requirement"[[:space:]]*:[[:space:]]*"state-schema-migration-pending"',
    );
    expect(migration.slice(preflight, doctor)).toContain(
      '"checkId"[[:space:]]*:[[:space:]]*"core/doctor/agent-deletion-journal"',
    );
    expect(migration.slice(preflight, doctor)).toContain("DOCTOR_REQUIRED=1");
    expect(migration.slice(preflight, doctor)).toContain(
      "Existing database state is current -- skipping full Doctor migration.",
    );
    expect(migration.slice(preflight, doctor)).toContain(
      "Doctor preflight could not inspect existing data",
    );
    expect(migration.slice(preflight, doctor)).not.toContain(
      "pending repair or could not prove current state",
    );
    expect(migration.slice(0, doctor)).toContain(
      'DOCTOR_REQUIRED="$ASKPEPIO_PLUGIN_REPAIR_REQUIRED"',
    );
    expect(script).toContain("NEXUS_PROFILE_MIGRATED=1\n        ASKPEPIO_PLUGIN_REPAIR_REQUIRED=1");
  });

  it("skips Doctor on a fresh runtime and lets onboarding install the Gateway once", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const migrationStart = script.indexOf("# Upgrade over an existing install");
    const migrationEnd = script.indexOf("# Default AI provider (optional)", migrationStart);
    const migration = script.slice(migrationStart, migrationEnd);
    const onboardingStart = script.indexOf("ONBOARD_ARGS=(onboard --non-interactive");
    const freshStart = script.indexOf("else\n  ONBOARD_RAN=1", onboardingStart);
    const freshEnd = script.indexOf('[[ -n "$ONBOARD_KEY_FILE" ]]', freshStart);
    const onboarding = script.slice(onboardingStart, freshEnd);
    const freshOnboarding = script.slice(freshStart, freshEnd);

    expect(migration).toContain(
      'if [[ ( "$REUSE_INSTALLED_RUNTIME" != "1" || "$ASKPEPIO_PLUGIN_REPAIR_REQUIRED" == "1" ) && ( -d "$PREFIX/agents" || -e "$PREFIX/state/openclaw.sqlite" ) ]]; then',
    );
    expect(migration).not.toContain('-d "$PREFIX/bin"');
    expect(migration).not.toContain('-d "$PREFIX/tools"');
    expect(onboarding).toContain("ONBOARD_ARGS=(onboard --non-interactive");
    expect(onboarding).toContain("--install-daemon");
    expect(onboarding).toContain("SETUP_ARGS=(");
    expect(onboarding).toContain("--install-daemon");
    expect(freshOnboarding).not.toContain("gateway start --json");
    expect(freshOnboarding).not.toContain("gateway install --json");
  });

  it("stops a loaded Gateway before replacing its CLI runtime", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const guard = script.indexOf(
      'if [[ "$REUSE_INSTALLED_RUNTIME" != "1" || "$ASKPEPIO_PATH_REPAIR_REQUIRED" == "1" ]]',
    );
    const loaded = script.indexOf('launchctl print "$GATEWAY_SERVICE_TARGET"', guard);
    const stop = script.indexOf("gateway stop --force --json", loaded);
    const install = script.indexOf('"$INSTALL_CLI" --json --runtime-only', stop);

    expect(guard).toBeGreaterThanOrEqual(0);
    expect(loaded).toBeGreaterThan(guard);
    expect(stop).toBeGreaterThan(loaded);
    expect(install).toBeGreaterThan(stop);
    expect(script.slice(guard, install)).toContain('REUSE_INSTALLED_RUNTIME" != "1"');
    expect(script.slice(guard, install)).toContain('ASKPEPIO_PATH_REPAIR_REQUIRED" == "1"');
    expect(script.slice(stop, install)).toContain(
      "the running Gateway could not be stopped safely",
    );
  });

  it("restores the previous private runtime, wrapper, and markers after a failed replacement", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const functionsStart = script.indexOf("restore_previous_runtime() {");
    const functionsEnd = script.indexOf("# PackageKit termination", functionsStart);
    expect(functionsStart).toBeGreaterThanOrEqual(0);
    expect(functionsEnd).toBeGreaterThan(functionsStart);

    const root = realpathSync(mkdtempSync(join(tmpdir(), "openclaw-pkg-runtime-rollback-")));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const prefix = join(root, "prefix");
    const runtime = join(prefix, "tools", "node-v24.22.1");
    const wrapper = join(prefix, "bin", "openclaw");
    mkdirSync(join(runtime, "bin"), { recursive: true });
    mkdirSync(join(prefix, "bin"), { recursive: true });
    // Skipped versions may have a CLI but no backups directory yet.
    writeFileSync(join(runtime, "old-runtime"), "old");
    writeFileSync(wrapper, "#!/bin/bash\necho old\n");
    chmodSync(wrapper, 0o755);
    writeFileSync(join(prefix, ".bundled-cli-package.sha256"), "old-package\n");
    writeFileSync(join(prefix, ".installer-runtime-applied"), "old-runtime-id\n");
    const nodeAlias = join(prefix, "tools", "node");
    const harness = join(root, "rollback.sh");
    writeFileSync(
      harness,
      [
        "#!/bin/bash",
        "set -euo pipefail",
        `PREFIX=${JSON.stringify(prefix)}`,
        `OPENCLAW_BIN=${JSON.stringify(wrapper)}`,
        `RUNTIME_MARKER=${JSON.stringify(join(prefix, ".installer-runtime-applied"))}`,
        "LOG_FILE=/dev/null",
        "GATEWAY_WAS_LOADED=0",
        "RUNTIME_ROLLBACK_DIR=",
        "PREVIOUS_RUNTIME_TARGET=",
        "log() { :; }",
        'run_as_console_user() { "$@"; }',
        script.slice(functionsStart, functionsEnd),
        `/bin/ln -sfn ${JSON.stringify(runtime)} ${JSON.stringify(nodeAlias)}`,
        "stage_previous_runtime",
        `test ! -e ${JSON.stringify(runtime)}`,
        `mkdir -p ${JSON.stringify(join(runtime, "bin"))}`,
        `printf partial > ${JSON.stringify(join(runtime, "partial"))}`,
        `printf '#!/bin/bash\\necho new\\n' > ${JSON.stringify(wrapper)}`,
        `printf new-package > ${JSON.stringify(join(prefix, ".bundled-cli-package.sha256"))}`,
        `printf new-runtime > ${JSON.stringify(join(prefix, ".installer-runtime-applied"))}`,
        "RUNTIME_ROLLBACK_DIR=",
        "PREVIOUS_RUNTIME_TARGET=",
        "RUNTIME_ROLLBACK_DIR=$(find \"$PREFIX/backups\" -maxdepth 1 -type d -name '.pkg-runtime-rollback-*' | head -n1)",
        'PREVIOUS_RUNTIME_TARGET=$(head -n1 "$RUNTIME_ROLLBACK_DIR/runtime-target")',
        "restore_previous_runtime",
        'APP_PATH="$PREFIX" GATEWAY_WAS_LOADED=1',
        'mkdir -p "$PREFIX/Contents/Resources" "$PREFIX/desktop-account"',
        'echo enabled > "$PREFIX/Contents/Resources/askpepio-accounts.url"',
        'touch "$PREFIX/desktop-account/sign-in-required"',
        'run_as_console_user() { touch "$PREFIX/unexpected-start"; }',
        "restart_previous_gateway",
        'test ! -e "$PREFIX/unexpected-start"',
        'run_as_console_user() { "$@"; }',
        "GATEWAY_WAS_LOADED=0",
        `test -f ${JSON.stringify(join(runtime, "old-runtime"))}`,
        `test ! -e ${JSON.stringify(join(runtime, "partial"))}`,
        `grep -q 'echo old' ${JSON.stringify(wrapper)}`,
        `grep -q old-package ${JSON.stringify(join(prefix, ".bundled-cli-package.sha256"))}`,
        `grep -q old-runtime-id ${JSON.stringify(join(prefix, ".installer-runtime-applied"))}`,
        `test "$(readlink ${JSON.stringify(nodeAlias)})" = ${JSON.stringify(runtime)}`,
        // A matching Node keeps its inode while an interrupted CLI replacement rolls back.
        `INSTALL_CLI=${JSON.stringify(join(process.cwd(), "scripts/install-cli.sh"))}`,
        "ARCH=arm64 NODE_TARBALL=node-v24.22.1-darwin-arm64.tar.gz",
        'runtime="$PREFIX/tools/node-v24.22.1"',
        'package="$runtime/lib/node_modules/openclaw"',
        'mkdir -p "$package"',
        'echo old > "$package/entry"',
        `printf "%s\\n" "#!/bin/bash" 'case "$1" in -p) echo v24.22.1arm64;; -v) echo v24.22.1;; esac' > "$runtime/bin/node"`,
        'printf "#!/bin/bash\\nexit 0\\n" > "$runtime/bin/npm"',
        'chmod +x "$runtime/bin/node" "$runtime/bin/npm"',
        'ln "$runtime/bin/node" "$PREFIX/saved-node"',
        "stage_previous_runtime",
        'test "$runtime/bin/node" -ef "$PREFIX/saved-node"',
        'test ! -e "$package"',
        'mkdir "$package"',
        'echo partial > "$package/entry"',
        "restore_previous_runtime",
        'grep -qx old "$package/entry"',
        'test "$runtime/bin/node" -ef "$PREFIX/saved-node"',
        // Successful migrations retire only the old package before the next launch.
        "stage_previous_runtime",
        'mkdir "$package"',
        'echo new > "$package/entry"',
        "PRODUCT_IDENTITY_PREFIX=ai.pepio",
        "CONSOLE_UID=$(id -u)",
        "commit_runtime_upgrade",
        'test -z "$RUNTIME_ROLLBACK_DIR"',
        'test -z "${RUNTIME_CLEANUP_PID:-}"',
        'grep -qx old "$PREFIX"/backups/.pkg-runtime-retired-*/cli-package/entry',
        'test -z "$(find "$PREFIX/backups" -name ".pkg-runtime-rollback-*")"',
        'grep -qx new "$package/entry"',
        'test "$runtime/bin/node" -ef "$PREFIX/saved-node"',
      ].join("\n"),
    );
    const result = spawnSync("/bin/bash", [harness], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
  });

  it("reuses an identical successfully migrated bundled runtime", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const markerCheck = script.indexOf('APPLIED_RUNTIME_ID="$(/usr/bin/head -n1');
    const install = script.indexOf('"$INSTALL_CLI" --json --runtime-only');
    const migration = script.indexOf(
      'if [[ ( "$REUSE_INSTALLED_RUNTIME" != "1" || "$ASKPEPIO_PLUGIN_REPAIR_REQUIRED" == "1" ) && ( -d "$PREFIX/agents"',
    );
    const markerWrite = script.indexOf('"$RUNTIME_ID" "$GATEWAY_SHA" "$RUNTIME_MARKER"', migration);

    expect(markerCheck).toBeGreaterThanOrEqual(0);
    expect(markerCheck).toBeLessThan(install);
    expect(script.slice(markerCheck, install)).toContain('APPLIED_RUNTIME_ID" == "$RUNTIME_ID"');
    expect(script).toContain('RUNTIME_ID="${CLI_PACKAGE_TGZ_SHA256}:${NODE_TARBALL_SHA256:-none}"');
    expect(migration).toBeGreaterThan(install);
    expect(markerWrite).toBeGreaterThan(migration);
    expect(script.slice(migration, markerWrite)).toContain("MIGRATION_OK=0");
  });

  it("does not copy historical startup-migration backups into each pkg backup", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const stateBackup = script.indexOf("while IFS= read -r STATE_FILE;");
    const agentBackup = script.indexOf("while IFS= read -r DB_FILE;", stateBackup);
    const block = script.slice(stateBackup, agentBackup);

    expect(block).toContain("! -name '*.pre-startup-migration-*.bak'");
    expect(block).not.toContain('/bin/cp -a "$PREFIX/state"');
  });

  it("defers only an unchanged desktop account preset to the authenticated app", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const root = mkdtempSync(join(tmpdir(), "pkg-nexus-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const resources = join(root, "Contents/Resources");
    mkdirSync(resources, { recursive: true });
    writeFileSync(
      join(resources, "mac-nexus-preset.sh"),
      readFileSync("scripts/mac-nexus-preset.sh"),
    );
    writeFileSync(join(resources, "nexus-preset.env"), "NEXUS_PRESET=1\nNEXUS_PRESET_VERSION=7\n");
    writeFileSync(join(resources, "askpepio-accounts.url"), "https://accounts.example.invalid");
    const cli = join(root, "openclaw");
    writeFileSync(cli, '#!/bin/bash\necho called >> "$HOME/calls"\nexit 1\n', { mode: 0o755 });
    const run = () =>
      spawnSync(
        "/bin/bash",
        [
          "-c",
          `
      set -eu
      APP_PATH="$HOME" PREFIX="$HOME" CONSOLE_HOME="$HOME" LOG_FILE="$HOME/log"
      ONBOARDING_ALREADY_COMPLETED=1 ONBOARD_OK=1 ONBOARDING_CONNECTION_MODE=local
      AI_BASE_URL=https://example.invalid DEFER_ACCOUNT_GATEWAY=0
      log() { echo "$*"; }
      run_as_console_user() { "$@"; }
      ${script.slice(script.indexOf("NEXUS_PRESET_SCRIPT="), script.indexOf("GOOGLE_WORKSPACE_PRESET_SCRIPT="))}
    `,
        ],
        {
          env: { HOME: root, OPENCLAW_BIN_OVERRIDE: cli, NODE_BIN_OVERRIDE: process.execPath },
          encoding: "utf8",
        },
      );
    for (const version of ["7", "6", ""]) {
      writeFileSync(join(root, ".nexus-preset-applied"), version);
      writeFileSync(join(root, "calls"), "");
      const result = run();
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(join(root, "calls"), "utf8").includes("called")).toBe(version !== "7");
    }
  });

  it("still applies the Nexus preset when default-provider onboarding fails", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const failure = script.indexOf(
      'log "WARN: onboarding or subsequent provider setup did not finish.',
    );
    const nexus = script.indexOf("NEXUS_PRESET_SCRIPT=", failure);
    const defaults = script.indexOf('if [[ "$ONBOARD_OK" == "1" ]]', nexus);

    expect(failure).toBeGreaterThanOrEqual(0);
    expect(nexus).toBeGreaterThan(failure);
    expect(script.slice(failure, nexus)).not.toContain("exit 0");
    expect(script.slice(nexus, defaults)).toContain("--repair-missing");
    expect(defaults).toBeGreaterThan(nexus);
  });

  it("refreshes changed bundled settings without coupling them to the user default", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const appliedCheck = script.indexOf('DEFAULT_PROVIDER_AUTH_ID="$(printf');
    const keyFile = script.indexOf('ONBOARD_KEY_FILE="$(/usr/bin/mktemp', appliedCheck);
    const setupArgs = script.indexOf("SETUP_ARGS=(", keyFile);

    expect(appliedCheck).toBeGreaterThanOrEqual(0);
    expect(script.slice(appliedCheck, keyFile)).toContain(
      "'provider=%s\\nbase_url=%s\\nmodel=%s\\napi_key=%s\\n'",
    );
    expect(script.slice(appliedCheck, keyFile)).toContain(
      '"$AI_PROVIDER" "$AI_BASE_URL" "$AI_MODEL" "$AI_API_KEY"',
    );
    expect(script.slice(appliedCheck, keyFile)).toContain(
      '"$PREFIX/.default-provider-auth-applied"',
    );
    expect(script.slice(appliedCheck, keyFile)).toContain(
      "APPLIED_PROVIDER_MODEL_REF=\"$(/usr/bin/sed -n '2p'",
    );
    expect(script.slice(appliedCheck, keyFile)).toContain(
      "DEFAULT_PROVIDER_SETUP_ALREADY_APPLIED=1",
    );
    expect(script.slice(keyFile - 160, keyFile)).toContain(
      '"$DEFAULT_PROVIDER_AUTH_ALREADY_APPLIED" != "1"',
    );
    expect(setupArgs).toBeGreaterThan(keyFile);
    expect(script.slice(setupArgs, setupArgs + 700)).toContain(
      '[[ -n "$ONBOARD_KEY_FILE" ]] && SETUP_ARGS+=(--api-key-file "$ONBOARD_KEY_FILE")',
    );
    expect(script.slice(setupArgs, setupArgs + 700)).toContain(
      "SETUP_ARGS+=(--resolved-model-file",
    );
    expect(script).toContain(
      '"$DEFAULT_PROVIDER_AUTH_ID" "$DEFAULT_PROVIDER_MODEL_REF" "$PREFIX/.default-provider-auth-applied"',
    );
    expect(script).toContain('"$DEFAULT_PROVIDER_SETUP_ALREADY_APPLIED" == "1"');
  });

  it.each([
    ["fresh", false, "locked", "onboard", "--skip-daemon"],
    ["upgrade awaiting login", true, "locked", "", ""],
    ["signed out with bundled model", true, "locked-model", "", ""],
    ["upgrade missing account binding", true, "missing", "", ""],
    ["signed-in upgrade", true, "bound", "gateway install", "--json"],
    ["stale bundled service", true, "stale", "--replace-stopped-gateway", "--no-activate"],
    [
      "previous installer stopped before handoff",
      true,
      "interrupted",
      "--replace-stopped-gateway",
      "--no-activate",
    ],
    ["matching bundled service", true, "current", "gateway start", "--json"],
    ["replacement refused", true, "refused", "--replace-stopped-gateway", "--no-activate"],
  ] as const)("selects the Gateway lifecycle for %s", (_, seen, state, command, flag) => {
    const root = mkdtempSync(join(tmpdir(), "pkg-account-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const resources = join(root, "Contents/Resources");
    mkdirSync(resources, { recursive: true });
    writeFileSync(join(resources, "askpepio-accounts.url"), "https://accounts.example.invalid");
    mkdirSync(join(root, "desktop-account"));
    if (state.startsWith("locked")) {
      writeFileSync(join(root, "desktop-account/sign-in-required"), "https://models.invalid");
    }
    const stale = ["stale", "interrupted", "refused"].includes(state);
    if (state === "bound" || stale || state === "current") {
      writeFileSync(
        join(root, "desktop-account/browser-owner"),
        `${"a".repeat(36)}\n${"b".repeat(64)}\nuser@example.invalid`,
      );
    }
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const result = spawnSync(
      "/bin/bash",
      [
        "-c",
        `
set -eu
log() { echo "$*"; }
run_as_console_user() { echo "$*" >> "$PREFIX/calls"; }
APP_PATH="$PREFIX" CONSOLE_HOME="$PREFIX" OPENCLAW_BIN=cli APP_DEFAULTS_DOMAIN=""
AI_BASE_URL=https://models.invalid AI_MODEL="${state === "locked-model" ? "bundled" : ""}" APPLY_DEFAULT_PROVIDER=1
DEFAULT_PROVIDER_SETUP_ALREADY_APPLIED=${state === "locked-model" ? 1 : 0} DEFAULT_PROVIDER_CAPABILITIES_SYNCED=1
ENV_SHA256=fixture DEFAULT_PROVIDER_MODEL_REF=vllm/bundled DEFAULT_PROVIDER_AUTH_ID=fixture
ONBOARD_KEY_FILE="" RESOLVED_MODEL_FILE="" LOG_FILE="$PREFIX/log"
GATEWAY_WAS_LOADED=0 GATEWAY_SERVICE_PLIST="$PREFIX/plist"
if [[ ${stale || state === "current"} == true ]]; then
  GATEWAY_WAS_LOADED=1 GATEWAY_STOPPED_FOR_RUNTIME=1 PRODUCT_IDENTITY_PREFIX=ai.pepio
  GATEWAY_SERVICE_LABEL=ai.pepio
  touch "$GATEWAY_SERVICE_PLIST"
  if [[ ${state === "interrupted"} == true ]]; then
    GATEWAY_WAS_LOADED=0 GATEWAY_STOPPED_FOR_RUNTIME=0
  fi
  fixture_plist() {
    case "$2" in
      "Print :ProgramArguments:3") echo "$PREFIX/runtime/service/bun" ;;
      "Print :OpenClawRuntimeBuildID") echo build-two ;;
      "Print :ProgramArguments") echo "    $PREFIX/runtime/${state === "current" ? "build-two" : "build-one"}/lib/node_modules/openclaw/dist/index.js"
        echo "    gateway" ;;
    esac
  }
  gateway_service_identity_matches() { return 0; }
  gateway_service_logs_match() { return 0; }
  run_as_console_user() { echo "$*" >> "$PREFIX/calls"; return ${state === "refused" ? 1 : 0}; }
fi
${script.slice(script.indexOf("ONBOARD_ARGS=("), script.indexOf("default_provider_auth_binding_ready()"))}
ONBOARDING_ALREADY_COMPLETED=${seen ? 1 : 0}
${script.slice(script.indexOf("gateway_needs_bundled_handoff()")).replaceAll("/usr/libexec/PlistBuddy", "fixture_plist")}
`,
      ],
      { encoding: "utf8", env: { ...process.env, PREFIX: root } },
    );
    expect(result.status, result.stderr).toBe(0);
    const recorded = readdirSync(root).includes("calls")
      ? readFileSync(join(root, "calls"), "utf8")
      : "";
    if (stale) {
      expect(recorded).not.toContain("gateway start");
      expect(recorded).not.toContain("gateway install");
      expect(recorded.trim().split("\n")).toHaveLength(1);
      if (state === "refused") {
        expect(result.stdout).toContain("gateway=deferred");
      }
    } else if (state !== "bound" && state !== "current") {
      expect(result.stdout).toContain("gateway=deferred");
      expect(result.stdout).not.toContain("installs the Gateway LaunchAgent");
    }
    if (!command) {
      expect(recorded).toBe("");
    } else {
      expect(recorded).toContain(command);
      expect(recorded).toContain(flag);
    }
  });

  it.each([true, false])(
    "settles skipped-onboarding capability sync (Gateway ready before deadline: %s)",
    (readyBeforeDeadline) => {
      const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
      const start = script.indexOf("default_provider_auth_binding_ready() {");
      const root = mkdtempSync(join(tmpdir(), "pkg-delayed-owner-"));
      onTestFinished(() => rmSync(root, { recursive: true, force: true }));
      const cli = join(root, "openclaw");
      writeFileSync(
        cli,
        `#!/bin/bash
set -eu
case "$1 $2" in
  "gateway start") test "$OPENCLAW_MAC_PKG_POSTINSTALL" = 1 && touch "$OPENCLAW_PREFIX/starting" ;;
  "models set") printf '%s' "$3" > "$OPENCLAW_PREFIX/primary" ;;
  "config get") cat "$OPENCLAW_PREFIX/providers.json" ;;
  "config set")
    if [[ ! -f "$OPENCLAW_PREFIX/ready" ]]; then
      if [[ -f "$OPENCLAW_PREFIX/starting" ]]; then touch "$OPENCLAW_PREFIX/ready"; fi
      echo "Gateway owning config: ECONNREFUSED" >&2
      exit 1
    fi
    printf '%s' "$4" > "$OPENCLAW_PREFIX/written.json" ;;
  *) exit 2 ;;
esac
`,
      );
      chmodSync(cli, 0o755);
      writeFileSync(join(root, "env"), "");
      writeFileSync(
        join(root, "providers.json"),
        JSON.stringify({
          vllm: {
            baseUrl: "https://example.invalid/v1/",
            models: [{ id: "existing", params: { supportsPiiReplace: null, keep: true } }],
          },
        }),
      );
      const result = spawnSync(
        "/bin/bash",
        [
          "-c",
          `
set -eu
cd "$PREFIX"
log() { echo "$*"; }
run_as_console_user() {
  if [[ "$READY_BEFORE_DEADLINE" == "false" && -n "\${SYNC_DEADLINE:-}" ]]; then
    SECONDS=$SYNC_DEADLINE
  fi
  "$@"
}
AI_API_KEY="" AI_PROVIDER=vllm AI_MODEL=existing AI_BASE_URL=https://example.invalid/v1
ENV_FILE="$PREFIX/env" OPENCLAW_BIN="$PREFIX/openclaw" CONSOLE_HOME="$PREFIX"
APPLY_DEFAULT_PROVIDER=1 DEFAULT_PROVIDER_AUTH_ALREADY_APPLIED=0 DEFAULT_PROVIDER_SETUP_ALREADY_APPLIED=0
DEFAULT_PROVIDER_CAPABILITIES_SYNCED=0 DEFAULT_PROVIDER_CAPABILITY_VERSION=pii-replace-v1
ONBOARDING_ALREADY_COMPLETED=1 ONBOARDING_CONNECTION_MODE=local HOSTS_LOCAL_GATEWAY_WITH_REMOTE_PRIMARY=0
GATEWAY_WAS_LOADED=1 PRODUCT_IDENTITY_PREFIX=ai.openclaw GATEWAY_SERVICE_PLIST="$PREFIX/service"
APP_PATH="$PREFIX/Fixture.app" APP_DEFAULTS_DOMAIN=""
ONBOARD_KEY_FILE="" RESOLVED_MODEL_FILE="" LOG_FILE="$PREFIX/log"
printf '%s:old\nvllm/existing\n' "$(/usr/bin/shasum -a 256 "$ENV_FILE" | awk '{print $1}')" > .default-provider-applied
${script.slice(start)}
`,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PREFIX: root,
            READY_BEFORE_DEADLINE: String(readyBeforeDeadline),
            DEFAULT_PROVIDER_SETUP: join(process.cwd(), "scripts/mac-default-provider-setup.sh"),
          },
        },
      );
      expect(result.stdout).toContain("skipping non-interactive onboarding");
      expect(readFileSync(join(root, "primary"), "utf8")).toBe("vllm/existing");
      if (!readyBeforeDeadline) {
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain("model capabilities are still pending");
        expect(readFileSync(join(root, ".default-provider-applied"), "utf8")).not.toContain(
          "pii-replace-v1",
        );
        return;
      }
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(join(root, ".default-provider-applied"), "utf8").split("\n")[2]).toBe(
        "pii-replace-v1",
      );
      expect(JSON.parse(readFileSync(join(root, "written.json"), "utf8"))).toEqual([
        { id: "existing", params: { supportsPiiReplace: true, keep: true } },
      ]);
    },
  );

  it("refreshes model capabilities on a DMG upgrade without rerunning provider onboarding", () => {
    const source = readFileSync("apps/macos/Sources/OpenClaw/AutoOnboardBootstrap.swift", "utf8");
    const sync = source.indexOf("func syncPendingCapabilitiesAfterConnection()");
    const command = source.indexOf('"--sync-pii-capability"', sync);

    expect(sync).toBeGreaterThanOrEqual(0);
    expect(command).toBeGreaterThan(sync);
    const channel = readFileSync("apps/macos/Sources/OpenClaw/ControlChannel.swift", "utf8");
    const connected = channel.slice(
      channel.indexOf('self.logger.info("control channel state -> connected")'),
    );
    expect(connected.slice(0, connected.indexOf("case .connecting:"))).toContain(
      "AutoOnboardBootstrap.shared.syncPendingCapabilitiesAfterConnection()",
    );
    expect(source).toContain('defaultProviderCapabilityVersion = "pii-replace-v1"');
    expect(source).toContain("defaultProviderCapabilitiesNeedSync(provider)");
  });

  it("does not trust an applied marker after the provider credential binding disappears", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const functionStart = script.indexOf("default_provider_auth_binding_ready() {");
    const functionEnd = script.indexOf('\nif [[ "$APPLY_DEFAULT_PROVIDER" == "1"', functionStart);
    expect(functionStart).toBeGreaterThanOrEqual(0);
    expect(functionEnd).toBeGreaterThan(functionStart);
    expect(script.slice(functionStart, functionEnd)).toContain(
      '"$DEFAULT_PROVIDER_SETUP" --openclaw-bin "$OPENCLAW_BIN" --check-auth-binding',
    );
    expect(script.slice(functionStart, functionEnd)).toContain('--expected-model-ref "$model_ref"');
    expect(script).toContain("The default-provider marker is stale");
    expect(script).toContain("The legacy default-provider marker is stale");
  });

  it("starts a matching local service without rewriting it and repairs branded identity drift", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const seen = script.indexOf('"openclaw.onboardingSeen"');
    const skip = script.indexOf(
      'log "Onboarding already completed -- skipping non-interactive onboarding."',
      seen,
    );
    const start = script.indexOf("gateway start --json", skip);
    const repairIdentity = script.indexOf("gateway install --force --json", start);
    const installMissing = script.indexOf("gateway install --json", start);
    const onboard = script.indexOf('log "==> Running non-interactive onboarding', skip);

    expect(seen).toBeGreaterThanOrEqual(0);
    expect(skip).toBeGreaterThan(seen);
    expect(script.slice(seen, skip)).toContain('DEFAULT_PROVIDER_SETUP_ALREADY_APPLIED" == "1"');
    expect(start).toBeGreaterThan(skip);
    expect(repairIdentity).toBeGreaterThan(start);
    expect(installMissing).toBeGreaterThan(repairIdentity);
    expect(onboard).toBeGreaterThan(installMissing);
    expect(script.slice(skip, start)).not.toContain('REUSE_INSTALLED_RUNTIME" != "1"');
    expect(script.slice(skip, onboard)).toContain(
      'gateway_service_identity_matches "$GATEWAY_SERVICE_PLIST" "$GATEWAY_SERVICE_LABEL" "$PREFIX"',
    );
    expect(script.slice(skip, repairIdentity)).toContain(
      '"$PRODUCT_IDENTITY_PREFIX" == "ai.openclaw"',
    );
    expect(script.slice(skip, onboard)).toContain(
      'HOSTS_LOCAL_GATEWAY_WITH_REMOTE_PRIMARY" == "1"',
    );
    expect(script.slice(skip, onboard)).toContain('ONBOARDING_CONNECTION_MODE" != "remote"');
    expect(script.slice(skip, onboard)).toContain('-f "$GATEWAY_SERVICE_PLIST"');
    expect(script.slice(skip, onboard)).toContain(
      "Remote connection mode is configured without a local companion Gateway",
    );
  });

  it("preserves remote connection mode and does not apply the local default-provider preset", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const remoteGuard = script.indexOf('if [[ "$ONBOARDING_CONNECTION_MODE" == "remote" ]]; then');
    const providerSetup = script.indexOf(
      'if [[ "$APPLY_DEFAULT_PROVIDER" == "1" && -n "$AI_BASE_URL"',
      remoteGuard,
    );

    expect(remoteGuard).toBeGreaterThanOrEqual(0);
    expect(providerSetup).toBeGreaterThan(remoteGuard);
    expect(script.slice(remoteGuard, providerSetup)).toContain("APPLY_DEFAULT_PROVIDER=0");
    expect(script).toContain(
      '"$ONBOARDING_ALREADY_COMPLETED" == "1" || "$ONBOARDING_CONNECTION_MODE" == "remote"',
    );
    expect(script).not.toContain(
      'defaults write "$BUNDLE_ID" "openclaw.connectionMode" -string "local"',
    );
  });

  it("rolls back runtime and migration data before onboarding after a required Doctor failure", () => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const doctorFailure = script.indexOf('rollback_failed_upgrade "Doctor migration failed"');
    const backupFailure = script.indexOf(
      'rollback_failed_upgrade "the pre-upgrade backup could not be completed"',
    );
    const onboarding = script.indexOf("# Default AI provider (optional)");

    expect(doctorFailure).toBeGreaterThanOrEqual(0);
    expect(backupFailure).toBeGreaterThan(doctorFailure);
    expect(backupFailure).toBeLessThan(onboarding);
    const restore = script.slice(
      script.indexOf("restore_migration_backup()"),
      script.indexOf("rollback_failed_upgrade()"),
    );
    expect(restore).toContain("CURRENT_DB_FILE");
    expect(restore.indexOf('/bin/rm -f "$CURRENT_DB_FILE"')).toBeLessThan(
      restore.indexOf('/bin/cp -a "$BACKUP_FILE"'),
    );
    expect(script.slice(doctorFailure, doctorFailure + 100)).toContain("exit 0");
    expect(script.slice(backupFailure, backupFailure + 140)).toContain(
      'rollback_failed_upgrade "the pre-upgrade backup could not be completed" 0',
    );
    expect(script.slice(backupFailure, backupFailure + 180)).toContain("exit 0");
  });
  it.each([true, false])(
    "backs up a skipped-version profile even with read-only backups=%s",
    (locked) => {
      const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
      const root = realpathSync(mkdtempSync(join(tmpdir(), "pkg-upgrade-")));
      const backups = join(root, "backups");
      mkdirSync(backups);
      onTestFinished(() => {
        chmodSync(backups, 0o700);
        rmSync(root, { recursive: true, force: true });
      });
      if (locked) {
        chmodSync(backups, 0o555);
      }
      mkdirSync(join(root, "state"));
      mkdirSync(join(root, "agents/main"), { recursive: true });
      const files = ["openclaw.json", "state/openclaw.sqlite", "agents/main/jobs.sqlite-wal"];
      for (const file of files) {
        writeFileSync(join(root, file), file);
      }
      const result = spawnSync(
        "/bin/bash",
        [
          "-c",
          [
            'PREFIX="$1"; LOG_FILE="$PREFIX/log"; BACKUP_START=$SECONDS',
            'run_as_console_user() { "$@"; }',
            'log() { echo "$*" >> "$LOG_FILE"; }',
            script.slice(
              script.indexOf('    BACKUP_DIR="$PREFIX/backups/pre-upgrade-'),
              script.indexOf('    log "[install] phase=backup durationSec='),
            ),
            '[[ "$BACKUP_OK" == 1 ]] && echo "$BACKUP_DIR"',
          ].join("\n"),
          "backup",
          root,
        ],
        { encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(0);
      const snapshot = result.stdout.trim();
      expect(
        snapshot.startsWith(locked ? root + "/.pre-upgrade-" : backups + "/pre-upgrade-"),
      ).toBe(true);
      for (const file of files) {
        expect(readFileSync(join(snapshot, file), "utf8")).toBe(file);
        expect(readFileSync(join(root, file), "utf8")).toBe(file);
      }
    },
  );
});

it("only reuses a healthy running account service on an unchanged installation", () => {
  const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
  const helper = script
    .slice(
      script.indexOf("gateway_account_service_ready()"),
      script.indexOf("DEFER_ACCOUNT_GATEWAY=0", script.indexOf("gateway_account_service_ready()")),
    )
    .replaceAll("/bin/launchctl", "fake_launchctl")
    .replaceAll("/usr/sbin/lsof", "fake_lsof")
    .replaceAll("/usr/bin/curl", "fake_curl");
  const root = mkdtempSync(join(tmpdir(), "package-live-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const result = spawnSync(
    "/bin/bash",
    [
      "-c",
      `
set -eu
APP_PATH="$1" PREFIX="$1" GATEWAY_SERVICE_TARGET=fixture PRODUCT_IDENTITY_PREFIX=ai.pepio
mkdir -p "$1/Contents/Resources" "$1/desktop-account"
echo url > "$1/Contents/Resources/askpepio-accounts.url"
echo account > "$1/desktop-account/browser-owner"
fake_launchctl() { echo "pid = 342"; }
fake_lsof() { [[ "$*" == *"-p 342 "* && "$*" == *"127.0.0.1:43384"* ]]; }
fake_curl() { echo "$health"; }
${helper}
health=200 GATEWAY_DECISION_REASON=runtime-unchanged
gateway_account_service_ready
health=503
if gateway_account_service_ready; then exit 1; fi
health=200 GATEWAY_DECISION_REASON=profile-path-repair
if gateway_account_service_ready; then exit 2; fi
GATEWAY_DECISION_REASON=runtime-unchanged
touch "$1/desktop-account/sign-in-required"
if gateway_account_service_ready; then exit 3; fi
`,
      "_",
      root,
    ],
    { encoding: "utf8" },
  );
  expect(result.status, result.stderr).toBe(0);
});
