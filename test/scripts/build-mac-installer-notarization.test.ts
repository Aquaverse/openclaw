import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { useAutoCleanupTempDirTracker } from "../helpers/temp-dir.js";

const tempDirs = useAutoCleanupTempDirTracker(afterEach);
const sourceSha = "a".repeat(40);
const submissionId = "11111111-2222-4333-8444-555555555555";
const pkgSubmissionId = "66666666-7777-4888-8999-aaaaaaaaaaaa";

it.runIf(process.platform === "darwin")(
  "resumes the retained app submission and notarizes the final pkg",
  () => {
    const root = tempDirs.make("askpepio-installer-notary-resume-");
    const scripts = path.join(root, "scripts");
    const lib = path.join(scripts, "lib");
    const dist = path.join(root, "dist");
    const recovery = path.join(dist, ".notarization-recovery");
    const staged = path.join(root, "staged", "AskPepio.app");
    const bin = path.join(root, "bin");
    fs.mkdirSync(path.join(staged, "Contents", "MacOS"), { recursive: true });
    fs.mkdirSync(lib, { recursive: true });
    fs.mkdirSync(recovery, { recursive: true });
    fs.mkdirSync(bin);

    for (const file of [
      "build-mac-installer.sh",
      "notarize-mac-artifact.sh",
      "lib/askpepio-distribution.sh",
      "lib/build-metadata.sh",
      "lib/mac-node-distribution-cache.sh",
      "lib/mac-notarization-recovery.py",
      "lib/mac-installer-node-runtime.sh",
      "lib/mac-installer-component.sh",
      "lib/mac-installer-reinstall.sh",
      "lib/plistbuddy.sh",
      "mac-pkg-postinstall.sh",
      "mac-pkg-preinstall.sh",
    ]) {
      fs.copyFileSync(path.join("scripts", file), path.join(scripts, file));
    }
    fs.chmodSync(path.join(scripts, "build-mac-installer.sh"), 0o755);
    fs.chmodSync(path.join(scripts, "notarize-mac-artifact.sh"), 0o755);

    fs.writeFileSync(
      path.join(staged, "Contents", "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>ai.openclaw.mac</string>
<key>CFBundleShortVersionString</key><string>2026.12.9</string>
<key>CFBundleVersion</key><string>202612091</string>
</dict></plist>\n`,
    );
    const executable = path.join(staged, "Contents", "MacOS", "OpenClaw");
    fs.writeFileSync(executable, "#!/bin/bash\nexit 0\n");
    fs.chmodSync(executable, 0o755);

    const archive = path.join(recovery, "app.zip");
    expect(spawnSync("ditto", ["-c", "-k", "--keepParent", staged, archive]).status).toBe(0);
    const recoveryHelper = path.join(lib, "mac-notarization-recovery.py");
    const runRecovery = (...args: string[]) =>
      spawnSync("python3", [recoveryHelper, ...args], { encoding: "utf8" });
    expect(
      runRecovery("init", recovery, sourceSha, "2026.12.9", "202612091", "1", "1", "AskPepio.app")
        .status,
    ).toBe(0);
    fs.writeFileSync(
      path.join(recovery, "app-submission.json"),
      `${JSON.stringify({
        version: 1,
        artifactName: "app.zip",
        artifactSha256: createHash("sha256").update(fs.readFileSync(archive)).digest("hex"),
        submissionId,
      })}\n`,
    );
    expect(runRecovery("seal", recovery).status).toBe(0);

    const calls = path.join(root, "xcrun-calls.jsonl");
    fs.writeFileSync(path.join(bin, "codesign"), "#!/bin/bash\nexit 0\n");
    fs.writeFileSync(
      path.join(bin, "security"),
      "#!/bin/bash\necho '  1) ABC \"Developer ID Installer: Test\"'\n",
    );
    fs.writeFileSync(
      path.join(bin, "pkgbuild"),
      `#!${process.execPath}
import fs from "node:fs";
const args = process.argv.slice(2);
const output = args.at(-1);
if (args.includes("--analyze")) {
  fs.writeFileSync(output, '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><array><dict><key>RootRelativeBundlePath</key><string>AskPepio.app</string></dict></array></plist>');
} else {
  fs.accessSync(args[args.indexOf("--scripts") + 1] + "/preinstall", fs.constants.X_OK);
  fs.writeFileSync(output, "component package");
}
`,
    );
    fs.writeFileSync(
      path.join(bin, "productbuild"),
      `#!${process.execPath}
import fs from "node:fs";
fs.copyFileSync(process.argv[process.argv.indexOf("--distribution") + 1], ${JSON.stringify(path.join(root, "Distribution"))});
fs.writeFileSync(process.argv.at(-1), "product package");
`,
    );
    fs.writeFileSync(
      path.join(bin, "productsign"),
      `#!${process.execPath}
import fs from "node:fs";
fs.copyFileSync(process.argv.at(-2), process.argv.at(-1));
`,
    );
    fs.writeFileSync(path.join(bin, "pkgutil"), "#!/bin/bash\nexit 0\n");
    fs.writeFileSync(path.join(bin, "spctl"), "#!/bin/bash\nexit 0\n");
    fs.writeFileSync(
      path.join(bin, "xcrun"),
      `#!${process.execPath}
import fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + "\\n");
if (args[0] === "notarytool" && args[1] === "wait") {
  console.log(JSON.stringify({id: args[2], status: "Accepted"}));
} else if (args[0] === "notarytool" && args[1] === "submit") {
  console.log(JSON.stringify({id: ${JSON.stringify(pkgSubmissionId)}, status: "In Progress"}));
} else if (args[0] === "stapler" && args[1] === "staple" && !fs.statSync(args[2]).isDirectory()) {
  fs.appendFileSync(args[2], " stapled ticket");
}
`,
    );
    for (const command of [
      "codesign",
      "security",
      "pkgbuild",
      "pkgutil",
      "productbuild",
      "productsign",
      "spctl",
      "xcrun",
    ]) {
      fs.chmodSync(path.join(bin, command), 0o755);
    }

    const runBuild = () =>
      spawnSync("/bin/bash", [path.join(scripts, "build-mac-installer.sh")], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
          GIT_COMMIT: sourceSha,
          NOTARIZE: "1",
          NOTARYTOOL_PROFILE: "test-profile",
          OPENCLAW_INSTALLER_NEXUS_PRESET: "1",
          RESUME_NOTARIZATION: "1",
          SIGN_IDENTITY: "Developer ID Application: Test",
          SKIP_DMG: "1",
        },
      });
    const result = runBuild();
    expect(result.status, result.stderr).toBe(0);
    const closeTargets = spawnSync(
      "/usr/bin/xmllint",
      [
        "--xpath",
        '/installer-gui-script/pkg-ref[@id="ai.openclaw.mac.installer"]/must-close/app/@id',
        path.join(root, "Distribution"),
      ],
      { encoding: "utf8" },
    );
    expect(closeTargets.stdout.trim(), closeTargets.stderr).toBe('id="ai.openclaw.mac"');
    const xcrunCalls = fs
      .readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
    const submits = xcrunCalls.filter((call) => call[0] === "notarytool" && call[1] === "submit");
    expect(submits).toHaveLength(1);
    expect(submits[0]?.[2]).toContain("installer.pkg");
    expect(
      xcrunCalls.some(
        (call) => call[0] === "notarytool" && call[1] === "wait" && call[2] === submissionId,
      ),
    ).toBe(true);
    expect(
      xcrunCalls.some(
        (call) => call[0] === "notarytool" && call[1] === "wait" && call[2] === pkgSubmissionId,
      ),
    ).toBe(true);
    expect(fs.existsSync(path.join(dist, "AskPepio.app"))).toBe(true);
    expect(fs.readFileSync(path.join(dist, "AskPepio-2026.12.9-Install.pkg"), "utf8")).toBe(
      "product package stapled ticket",
    );
    expect(JSON.parse(fs.readFileSync(path.join(recovery, "manifest.json"), "utf8"))).toMatchObject(
      { completed: true, appName: "AskPepio.app" },
    );
    expect(runBuild().status).toBe(0);
    const resumedCalls = fs
      .readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
    expect(
      resumedCalls.filter((call) => call[0] === "notarytool" && call[1] === "submit"),
    ).toHaveLength(1);
  },
);
