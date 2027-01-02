import fs from "node:fs";
import path from "node:path";
import { probeTreeClone } from "@openclaw/fs-safe/copy";
import { afterEach, expect, it } from "vitest";
import { useAutoCleanupTempDirTracker } from "../../test/helpers/temp-dir.js";
import { withArtifactPreservingStateReads } from "../state/artifact-preserving-state-reads.js";
import { withEnvAsync } from "../test-utils/env.js";
import { loadOpenClawPluginsAsync } from "./loader.js";
import { resetPluginLoaderTestStateForTest } from "./loader.test-fixtures.js";
import { createPluginCache, withPluginCache } from "./plugin-cache.js";
import {
  createPluginGenerationMetrics,
  withPluginGenerationMetrics,
} from "./plugin-generation-metrics.js";
import { preparePluginGenerationArtifact } from "./plugin-generation-worker.js";
import { withPluginSourceCaptureStorage } from "./plugin-source-capture-context.js";
import { writeManagedNpmPlugin } from "./test-helpers/managed-npm-plugin.js";

const temp = useAutoCleanupTempDirTracker(afterEach);

it.skipIf(process.platform !== "darwin")(
  "reuses verified desktop package bytes across workers and rebuilds after changes",
  async ({ skip }) => {
    const stateDir = fs.realpathSync(temp.make("desktop-plugin-"));
    if (probeTreeClone(stateDir) !== "apfs") {
      skip();
      return;
    }
    const other = fs.realpathSync(temp.make("desktop-other-"));
    const rootDir = path.join(stateDir, "plugin");
    const source = path.join(rootDir, "index.js");
    const dep = path.join(rootDir, "node_modules", "fixture");
    fs.mkdirSync(dep, { recursive: true });
    fs.writeFileSync(
      path.join(rootDir, "package.json"),
      JSON.stringify({ name: "test", dependencies: { fixture: "1.0.0" } }),
    );
    fs.writeFileSync(source, "exports.value=1");
    fs.writeFileSync(
      path.join(dep, "package.json"),
      JSON.stringify({ name: "fixture", main: "index.js" }),
    );
    fs.writeFileSync(path.join(dep, "source.ts"), "export const value=2;");
    const child = path.join(dep, "index.js");
    fs.writeFileSync(child, "exports.value=2");
    const prepare = async (scope = stateDir) => {
      const metrics = createPluginGenerationMetrics();
      return withPluginSourceCaptureStorage({ stateDir: scope, placement: "state" }, async () => {
        const { artifact } = await withPluginGenerationMetrics(metrics, () =>
          preparePluginGenerationArtifact({ rootDir, source, desktopPackage: "slack" }),
        );
        try {
          expect(fs.readFileSync(artifact.resolve(source), "utf8")).toBe(
            fs.readFileSync(source, "utf8"),
          );
          expect(metrics.receiptFileReads).toBeGreaterThanOrEqual(8);
          return { metrics, digest: artifact.sourceDigest };
        } finally {
          await artifact.disposeAsync();
        }
      });
    };
    const inspection = await withArtifactPreservingStateReads(() => prepare());
    expect(inspection.metrics.cacheWrites).toBe(0);
    const cold = await prepare();
    expect(cold.metrics.cacheWrites).toBe(1);
    expect((await prepare(other)).metrics.cacheHits).toBe(0);
    const warm = await prepare();
    expect(warm.metrics.cacheHits).toBe(1);
    expect(warm.metrics.cacheDirectories).toBeGreaterThan(0);
    expect(warm.metrics.copiedBytes).toBeLessThan(cold.metrics.copiedBytes);
    expect(warm.digest).toBe(cold.digest);
    const cache = path.join(stateDir, "desktop-plugin-copies-v1");
    const slot = path.join(cache, fs.readdirSync(cache)[0]!);
    const entry = path.join(slot, "package-0", "node_modules", "plugin", "index.js");
    fs.writeFileSync(entry, "exports.value=9");
    const repaired = await prepare();
    expect(repaired.metrics.cacheHits).toBe(0);
    expect(repaired.digest).toBe(cold.digest);
    fs.unlinkSync(entry);
    fs.symlinkSync(source, entry);
    expect((await prepare()).metrics.cacheHits).toBe(0);
    fs.writeFileSync(path.join(slot, "package-0", "extra.js"), "never execute");
    expect((await prepare()).metrics.cacheHits).toBe(0);
    fs.writeFileSync(child, "exports.value=3");
    const changed = await prepare();
    expect(changed.metrics.cacheHits).toBe(0);
    expect(changed.digest).not.toBe(cold.digest);
    expect((await prepare()).metrics.cacheHits).toBe(1);
    fs.writeFileSync(source, "exports.value=4");
    expect((await prepare()).digest).not.toBe(changed.digest);
  },
);

it.skipIf(process.platform !== "darwin")(
  "registers a managed desktop channel again with current config on a cache hit",
  async ({ skip }) => {
    const stateDir = fs.realpathSync(temp.make("desktop-loader-"));
    if (probeTreeClone(stateDir) !== "apfs") {
      skip();
      return;
    }
    const packageName = "@openclaw/slack";
    const root = writeManagedNpmPlugin({
      stateDir,
      packageName,
      pluginId: "slack",
      version: "1.0.0",
    });
    fs.writeFileSync(
      path.join(root, "openclaw.plugin.json"),
      JSON.stringify({ id: "slack", channels: ["slack"], configSchema: { type: "object" } }),
    );
    fs.writeFileSync(
      path.join(root, "dist/index.js"),
      'module.exports = {id:"slack", register(api){api.registerGatewayMethod("fixture."+api.pluginConfig.account,()=>{});}};',
    );
    await withEnvAsync(
      {
        OPENCLAW_STATE_DIR: stateDir,
        OPENCLAW_LAUNCHD_LABEL: "ai.pepio",
        OPENCLAW_DISABLE_BUNDLED_PLUGINS: "1",
      },
      async () => {
        for (const account of ["first", "second"]) {
          await using cache = createPluginCache();
          const metrics = createPluginGenerationMetrics();
          try {
            const registry = await withPluginCache(cache, () =>
              withPluginSourceCaptureStorage({ stateDir, placement: "state" }, () =>
                withPluginGenerationMetrics(metrics, () =>
                  loadOpenClawPluginsAsync({
                    activate: false,
                    cache: false,
                    onlyPluginIds: ["slack"],
                    config: {
                      plugins: {
                        allow: ["slack"],
                        entries: { slack: { enabled: true, config: { account } } },
                        slots: { memory: "none" },
                      },
                    },
                    installRecords: {
                      slack: {
                        source: "npm",
                        spec: packageName + "@1.0.0",
                        version: "1.0.0",
                        installPath: root,
                      },
                    },
                  }),
                ),
              ),
            );
            expect(registry.plugins.find((p) => p.id === "slack")).toMatchObject({
              origin: "global",
              status: "loaded",
            });
            expect(registry.gatewayHandlers["fixture." + account]).toBeDefined();
            expect(
              registry.gatewayHandlers["fixture." + (account === "first" ? "second" : "first")],
            ).toBeUndefined();
            expect(metrics.retainedPinnedFiles).toBeGreaterThan(0);
            expect(metrics.cacheHits).toBe(account === "second" ? 1 : 0);
          } finally {
            resetPluginLoaderTestStateForTest();
          }
        }
      },
    );
  },
);
