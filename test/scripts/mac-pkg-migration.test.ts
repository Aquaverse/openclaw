import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("installer data migration", () => {
  const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
  const migrationStart = script.indexOf("# Upgrade over an existing install");
  const migrationEnd = script.indexOf("# Default AI provider (optional)", migrationStart);
  const migration = script.slice(migrationStart, migrationEnd);

  it("keeps bundled plugins visible during offline database migration", () => {
    expect(migration).toContain("OPENCLAW_SERVICE_REPAIR_POLICY=external");
    expect(migration).toContain(
      '"$OPENCLAW_BIN" doctor --fix --non-interactive --no-workspace-suggestions',
    );
    expect(migration).not.toContain("OPENCLAW_DISABLE_BUNDLED_PLUGINS");
  });

  it("backs up the canonical config before running installer migrations", () => {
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
    const preflight = migration.indexOf("doctor --lint --only core/doctor/state-schema --json");
    const doctor = migration.indexOf("doctor --fix --non-interactive", preflight);

    expect(migration.slice(0, preflight)).toContain(
      'DOCTOR_PREFLIGHT_FILE="$(/usr/bin/mktemp /private/tmp/',
    );
    expect(migration.slice(0, preflight)).toContain("run_as_console_user /usr/bin/env");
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
});
