import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { copyTree, probeTreeClone } from "@openclaw/fs-safe/copy";
import { createPluginGenerationArtifact } from "./plugin-generation-capture.js";
import { getPluginGenerationMetrics } from "./plugin-generation-metrics.js";
import { createPluginSourceCapture } from "./plugin-package-metadata-capture.js";
import {
  assertPrivatePluginSnapshotEntry,
  privatePluginSnapshotEntry,
} from "./plugin-source-snapshot-payload.js";

export type DesktopPluginClone = {
  capture: ReturnType<typeof createPluginSourceCapture>;
  files: Map<string, fs.BigIntStats>;
  directories: Set<string>;
};

// This is an untrusted copy hint. Never resolve modules, read manifests, or
// follow links from it. Recreate package links using the current install.
async function restore(slot: string): Promise<DesktopPluginClone> {
  privatePluginSnapshotEntry(slot, slot, "directory");
  const capture = createPluginSourceCapture();
  try {
    const clone = path.join(capture.directory, ".restore");
    await copyTree(slot, clone, { clone: "always" });
    const files = new Map<string, fs.BigIntStats>();
    const directories = new Set<string>();
    privatePluginSnapshotEntry(clone, clone, "directory");
    const roots: string[] = [];
    function visit(dir: string, prefix = "") {
      // One no-follow lookup supplies both type and custody information.
      const base = dir + path.sep;
      for (const name of fs.readdirSync(dir)) {
        const file = base + name;
        const relative = prefix + name;
        const stat = fs.lstatSync(file, { bigint: true });
        if (stat.isSymbolicLink()) {
          fs.unlinkSync(file);
        } else if (stat.isDirectory()) {
          assertPrivatePluginSnapshotEntry(file, clone, "directory", stat);
          if (!prefix) {
            roots.push(name);
          }
          directories.add(relative);
          visit(file, relative + path.sep);
        } else {
          assertPrivatePluginSnapshotEntry(file, clone, "file", stat);
          if (!prefix && name !== "package.json") {
            throw new Error("Unexpected desktop package file");
          }
          if (name === "package.json") {
            fs.unlinkSync(file);
          } else {
            files.set(relative, stat);
          }
        }
      }
    }
    visit(clone);
    for (const name of roots) {
      if (!/^package-\d+$/.test(name)) {
        throw new Error("Unexpected desktop package root");
      }
      fs.renameSync(path.join(clone, name), path.join(capture.directory, name));
    }
    fs.rmdirSync(clone);
    return { capture, files, directories };
  } catch (error) {
    await capture.disposeAsync();
    throw error;
  }
}

export async function captureDesktopPlugin(rootDir: string, stateDir: string, id: string) {
  const metrics = getPluginGenerationMetrics();
  const cache = path.join(stateDir, "desktop-plugin-copies-v1");
  const slot = path.join(cache, createHash("sha256").update(id).digest("hex"));
  const prepare = (clone?: DesktopPluginClone) =>
    createPluginGenerationArtifact(
      rootDir,
      undefined,
      (run) => run(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      clone ?? "transfer",
    );
  let enabled = false;
  const started = performance.now();
  let restoredAt: number | undefined;
  try {
    fs.mkdirSync(cache, { mode: 0o700, recursive: true });
    privatePluginSnapshotEntry(cache, cache, "directory");
    enabled = probeTreeClone(cache) === "apfs";
    if (enabled && fs.existsSync(slot)) {
      const clone = await restore(slot);
      restoredAt = performance.now();
      const expectedFiles = clone.files.size;
      const artifact = prepare(clone);
      const dirs = artifact.sourceSnapshotFacts?.directories;
      let actualFiles = 0;
      for (const file of artifact.sourceSnapshotFacts?.files.keys() ?? []) {
        if (file !== "package.json" && !file.endsWith(path.sep + "package.json")) {
          actualFiles++;
        }
      }
      if (
        expectedFiles !== actualFiles ||
        clone.files.size ||
        !dirs ||
        [...clone.directories].some((name) => !dirs.has(name))
      ) {
        await artifact.disposeAsync();
        throw new Error("Desktop plugin copy contains unexpected entries");
      }
      if (metrics) {
        metrics.cacheHits++;
      }
      return artifact;
    }
  } catch {
    if (metrics) {
      metrics.cacheFallbacks++;
    }
  } finally {
    if (metrics) {
      // On a hit the worker also hashes the installed files and verifies the clone.
      // Those checks belong to preparation, not filesystem cache I/O.
      metrics.cacheReadMs += (restoredAt ?? performance.now()) - started;
    }
  }
  const artifact = prepare();
  if (!enabled || !artifact.sourceSnapshotFacts) {
    return artifact;
  }
  const published = performance.now();
  let stage: string | undefined;
  try {
    // Publish only unexecuted worker files. The host will attach its own SDK,
    // credentials and runtime after ownership transfers. Keep one code-only slot per channel in this state directory.
    stage = fs.mkdtempSync(path.join(cache, "stage-"));
    const next = path.join(stage, "next");
    await copyTree(artifact.boundaryRoot, next, { clone: "always" });
    // Compiler aliases are empty generation-specific placeholders, never reusable code.
    if (artifact.executionAliases.size) {
      await fs.promises.rm(path.join(next, ".compiled"), { recursive: true, force: true });
    }
    if (fs.existsSync(slot)) {
      privatePluginSnapshotEntry(slot, slot, "directory");
      fs.renameSync(slot, path.join(stage, "old"));
    }
    fs.renameSync(next, slot);
    if (metrics) {
      metrics.cacheWrites++;
    }
  } catch {
    if (metrics) {
      metrics.cacheFallbacks++;
    }
  } finally {
    if (stage) {
      await fs.promises.rm(stage, { recursive: true, force: true }).catch(() => {
        if (metrics) {
          metrics.cacheFallbacks++;
        }
      });
    }
    if (metrics) {
      metrics.cacheWriteMs += performance.now() - published;
    }
  }
  return artifact;
}
