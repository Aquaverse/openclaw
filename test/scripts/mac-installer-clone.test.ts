import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

describe("AskPepio runtime staging", () => {
  it.skipIf(process.platform !== "darwin" || process.getuid?.() === 0)(
    "clones a runtime tree without merging or changing the source",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "runtime-clone-"));
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
      const helper = join(dir, "clone");
      const source = join(dir, "source");
      const target = join(dir, "target");
      mkdirSync(join(source, "lib"), { recursive: true });
      writeFileSync(join(source, "lib", "index.js"), "original");
      expect(
        spawnSync("/usr/bin/clang", ["scripts/lib/mac-installer-clone.c", "-o", helper]).status,
      ).toBe(0);
      expect(spawnSync(helper, [source, target]).status).toBe(0);
      expect(readFileSync(join(target, "lib", "index.js"), "utf8")).toBe("original");
      writeFileSync(join(target, "lib", "index.js"), "changed");
      expect(spawnSync(helper, [source, target]).status).toBe(1);
      expect(readFileSync(join(source, "lib", "index.js"), "utf8")).toBe("original");
      expect(readFileSync(join(target, "lib", "index.js"), "utf8")).toBe("changed");
    },
  );
});
