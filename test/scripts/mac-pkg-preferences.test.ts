import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const script = readFileSync("scripts/mac-pkg-postinstall.sh", "utf8");
const preferences = script.slice(
  script.indexOf("ONBOARDING_ALREADY_COMPLETED=0"),
  script.indexOf("# Preferences outlive"),
);
it.each([
  ["YES", "remote", "1", "1 remote 1"],
  ["true", "remote", "", "1 remote 0"],
  ["1", "local", "false", "1 local 0"],
  ["", "", "", "0  0"],
])(
  "reads onboarding %s mode %s hosting %s in one console user launch",
  (seen, mode, hosts, expected) => {
    const result = execFileSync(
      "/bin/bash",
      [
        "-c",
        `
set -eu
APP_DEFAULTS_DOMAIN=test
log(){ :; }
function run_as_console_user {
  echo launch >&3
  "$@"
}
exec 3>&1
${preferences
  .replace(
    "/bin/bash -c '",
    `/bin/bash -c '
fixture_defaults(){
 case "$3" in
 openclaw.onboardingSeen) echo "$SEEN";;
 openclaw.connectionMode) echo "$MODE";;
 openclaw.localGateway.hostWithRemotePrimary) echo "$HOSTS";;
 esac
}`,
  )
  .replaceAll("/usr/bin/defaults", "fixture_defaults")}
echo "$ONBOARDING_ALREADY_COMPLETED $ONBOARDING_CONNECTION_MODE $HOSTS_LOCAL_GATEWAY_WITH_REMOTE_PRIMARY"
`,
      ],
      { env: { SEEN: seen, MODE: mode, HOSTS: hosts }, encoding: "utf8" },
    );
    expect(result).toBe("launch\n" + expected + "\n");
  },
);
