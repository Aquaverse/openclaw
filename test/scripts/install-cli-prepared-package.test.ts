import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { requireNodeTool } from "../helpers/node-toolchain.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function write(root: string, relative: string, content: string, mode = 0o644) {
  const file = join(root, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content, { mode });
  return file;
}

it.each([false, true])(
  "installs the prepared bundled package without npm (preclone=%s)",
  (preclone) => {
    const root = join(tmpdir(), `openclaw-prepared-package-${process.pid}-${Date.now()}`);
    roots.push(root);
    const prefix = join(root, "prefix");
    const runtimeBin = join(prefix, "tools/node-v24.22.1/bin");
    mkdirSync(runtimeBin, { recursive: true });
    symlinkSync(requireNodeTool("node"), join(runtimeBin, "node"));
    symlinkSync("node-v24.22.1", join(prefix, "tools/node"));
    write(
      root,
      "prefix/tools/node-v24.22.1/bin/npm",
      `#!/bin/bash\nprintf invoked > "$root/npm-invoked"\nexit 97\n`,
      0o755,
    );
    write(
      root,
      "prepared/package.json",
      JSON.stringify({ name: "openclaw", version: "2026.11.5", type: "module" }),
    );
    write(
      root,
      "prepared/dist/entry.js",
      `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(join(root, "checks"))}, "v"); console.log("OpenClaw 2026.11.5")`,
    );
    write(root, "prepared/node_modules/example/package.json", JSON.stringify({ name: "example" }));
    write(root, "archive/package/package.json", JSON.stringify({ version: "2026.11.5" }));
    const archive = join(root, "openclaw-2026.11.5.tgz");
    const packed = spawnSync("tar", ["-czf", archive, "-C", join(root, "archive"), "package"], {
      encoding: "utf8",
    });
    expect(packed.status, packed.stderr).toBe(0);
    const archiveSha = createHash("sha256").update(readFileSync(archive)).digest("hex");

    const result = spawnSync(
      "/bin/bash",
      [
        "--noprofile",
        "--norc",
        "-c",
        `source "${join(process.cwd(), "scripts/install-cli.sh")}"\n` +
          (preclone
            ? 'mkdir "$ROOT/prefix/.pkg-clone.12345678" && mv "$ROOT/prepared" "$ROOT/prefix/.pkg-clone.12345678/package" || exit 1\n'
            : "") +
          `install_node() { :; }\nSET_NPM_PREFIX=0 ` +
          `OPENCLAW_PACKAGE_TGZ="$ROOT/openclaw-2026.11.5.tgz" ` +
          `OPENCLAW_PACKAGE_TGZ_SHA256=${archiveSha} ` +
          `OPENCLAW_PREPARED_PACKAGE_DIR="$ROOT/${preclone ? "prefix/.pkg-clone.12345678/package" : "prepared"}" main --runtime-only --npm --node-version 24.22.1 --prefix "$ROOT/prefix"`,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          ROOT: root,
          OPENCLAW_INSTALL_CLI_SH_NO_RUN: "1",
          BASH_ENV: "",
          ENV: "",
        },
      },
    );

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(
      existsSync(join(root, preclone ? "prefix/.pkg-clone.12345678/package" : "prepared")),
    ).toBe(!preclone);
    expect(readFileSync(join(root, "checks"), "utf8")).toBe("v");
    expect(existsSync(join(root, "npm-invoked"))).toBe(false);
    const installed = join(prefix, "tools/node-v24.22.1/lib/node_modules/openclaw");
    expect(readFileSync(join(installed, "package.json"), "utf8")).toContain(
      '"version":"2026.11.5"',
    );
    expect(readFileSync(join(installed, "node_modules/example/package.json"), "utf8")).toContain(
      '"name":"example"',
    );
    expect(readFileSync(join(prefix, ".bundled-cli-package.sha256"), "utf8")).toBe(
      `${archiveSha}\n`,
    );
    expect(
      spawnSync(join(prefix, "bin/openclaw"), ["--version"], { encoding: "utf8" }),
    ).toMatchObject({
      status: 0,
      stdout: "OpenClaw 2026.11.5\n",
    });
  },
);
