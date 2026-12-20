import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";

const helper = path.resolve("scripts/lib/mac-installer-ui.mjs");
it("keeps only UI updates live and refuses stale package receipts", () => {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), "mac-ui-"));
  onTestFinished(() => fs.rmSync(prefix, { recursive: true, force: true }));
  const next = path.join(prefix, "prepared");
  const current = path.join(prefix, "tools/node-v24/lib/node_modules/openclaw");
  for (const [dir, id] of [
    [current, "previous"],
    [next, "next"],
  ]) {
    fs.mkdirSync(path.join(dir, "dist/control-ui"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist/entry.js"), "same");
    fs.writeFileSync(
      path.join(dir, "dist/build-info.json"),
      JSON.stringify({ version: "1", buildId: id, commit: id }),
    );
    fs.writeFileSync(
      path.join(dir, "dist/control-ui/index.html"),
      `<html data-openclaw-control-ui-build-id="${id}-${"a".repeat(64)}">${id} UI</html>`,
    );
  }
  fs.symlinkSync("node-v24", path.join(prefix, "tools/node"), "dir");
  const sha = (dir: string) => {
    const result = spawnSync(process.execPath, [helper, "fingerprint", dir], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  expect(sha(next)).toBe(sha(current));
  const publish = () =>
    spawnSync(process.execPath, [helper, "publish", next, prefix, "old-sha"], { encoding: "utf8" });
  expect(publish().status).not.toBe(0);
  fs.writeFileSync(path.join(prefix, ".bundled-cli-package.sha256"), "old-sha");
  const result = publish();
  expect(result.status, result.stderr).toBe(0);
  const html = fs.readFileSync(path.join(current, "dist/control-ui/index.html"), "utf8");
  expect(html).toContain('build-id="previous-');
  expect(html).toContain("next UI");
  fs.writeFileSync(path.join(next, "dist/entry.js"), "changed");
  expect(sha(next)).not.toBe(sha(current));
});
