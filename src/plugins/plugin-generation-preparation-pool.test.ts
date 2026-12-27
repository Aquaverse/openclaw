import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { useAutoCleanupTempDirTracker } from "../../test/helpers/temp-dir.js";
import {
  captureRetainedNativeWorkerSource,
  closeDefaultRetainedNativeWorkerSource,
} from "../infra/worker-native-lifecycle.js";
import { preparationOwnerFor } from "./plugin-generation-preparation-pool.js";
import { preparePluginGenerationArtifact } from "./plugin-generation-worker.js";
import { withPluginSourceCaptureStorage } from "./plugin-source-capture-context.js";
import { writeArtifacts } from "./public-surface.test-support.js";

const temp = useAutoCleanupTempDirTracker(afterEach);
it.skipIf(process.platform !== "darwin")(
  "keeps concurrent desktop npm captures and their handles on separate workers",
  async () => {
    const stateDir = fs.realpathSync(temp.make("desktop-preparation-"));
    const packages = ["signal", "slack"].map((name) => {
      const rootDir = path.join(stateDir, "node_modules", "@openclaw", name);
      writeArtifacts(rootDir, {
        "package.json": { name, type: "module" },
        "index.js": `export default "${name}";`,
      });
      return { rootDir, source: path.join(rootDir, "index.js") };
    });
    const source = captureRetainedNativeWorkerSource({ runtimeGeneration: undefined });
    const owners = () => packages.map((pkg) => preparationOwnerFor(source, pkg.rootDir));
    try {
      vi.stubEnv("OPENCLAW_LAUNCHD_LABEL", "other");
      const [one, two] = owners();
      expect(one).toBe(two);
      vi.stubEnv("OPENCLAW_LAUNCHD_LABEL", "ai.pepio");
      const [first, second] = owners();
      expect(first).not.toBe(second);
      expect(owners()[0]).toBe(first);
      expect(
        preparationOwnerFor(
          source,
          path.join(stateDir, "node_modules", "openclaw", "dist", "extensions", "signal"),
        ),
      ).toBe(one);
      await withPluginSourceCaptureStorage({ stateDir, placement: "temporary" }, () =>
        Promise.all(
          packages.map(async (pkg) => {
            const { artifact } = await preparePluginGenerationArtifact(pkg);
            try {
              expect(fs.readFileSync(artifact.resolve(pkg.source), "utf8")).toContain(
                path.basename(pkg.rootDir),
              );
            } finally {
              await artifact.disposeAsync();
            }
          }),
        ),
      );
    } finally {
      vi.unstubAllEnvs();
      await closeDefaultRetainedNativeWorkerSource();
    }
  },
);
