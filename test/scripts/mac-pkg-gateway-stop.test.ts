import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
it.each(["runtime-changed", "profile-path-repair", "unverified", "draining"])(
  "drains the known desktop service before replacement (%s)",
  (reason) => {
    const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
    const stop = script.slice(
      script.indexOf("  STOP_START=$SECONDS"),
      script.indexOf('  log "[install] phase=gateway.stop durationSec='),
    );
    const result = spawnSync(
      "/bin/bash",
      [
        "-eu",
        "-c",
        [
          'log() { echo "$@"; }',
          "launch() { if [[ $1 == print ]]; then echo 'pid = 12345'; else echo bootout >&2; fi; }",
          "run_as_console_user() { echo cli >&2; }",
          reason === "draining"
            ? "kill() { echo drain; SECONDS=350; return 0; }"
            : "kill() { echo drain; return 1; }",
          "gateway_service_identity_matches() { return " +
            (reason === "unverified" ? 1 : 0) +
            "; }",
          "GATEWAY_SERVICE_PLIST=fixture",
          "GATEWAY_SERVICE_LABEL=ai.pepio GATEWAY_SERVICE_TARGET=fixture OPENCLAW_BIN=/usr/bin/true CONSOLE_HOME=/tmp PREFIX=/tmp LOG_FILE=/dev/stdout",
          "GATEWAY_DECISION_REASON=" +
            (reason === "profile-path-repair" ? reason : "runtime-changed"),
          stop.replaceAll("/bin/launchctl", "launch"),
          reason === "draining"
            ? '[[ "$GATEWAY_STOPPED_FOR_RUNTIME" == 0 ]]'
            : '[[ "$GATEWAY_STOPPED_FOR_RUNTIME" == 1 ]]',
        ].join("\n"),
      ],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout + result.stderr).toContain(
      reason === "runtime-changed" || reason === "draining" ? "bootout" : "cli",
    );
    expect(result.stdout.includes("drain")).toBe(
      reason === "runtime-changed" || reason === "draining",
    );
  },
);
