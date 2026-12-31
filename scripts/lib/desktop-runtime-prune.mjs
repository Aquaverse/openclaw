import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Audited npm artifacts: runtime exports use compiled JS. Mistral's optional
// "source" condition is not enabled by the desktop runtime. Re-audit on upgrades.
const developmentFiles = {
  "@ubjs/core": { versions: ["0.31.0-3"], omitDebugMaps: true, sources: ["src"], trees: [] },
  "css-select": { versions: ["7.0.0"], omitDebugMaps: true, sources: ["src"], trees: [] },
  domutils: { versions: ["4.1.2"], omitDebugMaps: true, sources: ["src"], trees: [] },
  "ip-address": { versions: ["10.7.7"], omitDebugMaps: true, sources: ["src"], trees: [] },
  "pg-protocol": { versions: ["1.16.1"], omitDebugMaps: true, sources: ["src"], trees: [] },

  "@modelcontextprotocol/sdk": {
    versions: ["1.32.2"],
    omitDebugMaps: true,
    sources: [],
    trees: [],
  },
  "@homebridge/ciao": { versions: ["1.3.12"], omitDebugMaps: true, sources: [], trees: [] },
  entities: {
    versions: ["4.5.0", "7.0.1", "8.1.0", "9.0.0"],
    omitDebugMaps: true,
    sources: [],
    trees: [],
  },
  "lru-cache": { versions: ["11.6.0"], omitDebugMaps: true, sources: [], trees: [] },
  gaxios: { versions: ["7.3.1"], omitDebugMaps: true, sources: [], trees: [] },
  ajv: { versions: ["8.20.0"], omitDebugMaps: true, sources: [], trees: [] },
  "json-schema-to-ts": { versions: ["3.1.1"], omitDebugMaps: true, sources: [], trees: [] },
  tar: { versions: ["7.5.22"], omitDebugMaps: true, sources: [], trees: [] },
  "@opentelemetry/api": { versions: ["1.10.0"], omitDebugMaps: true, sources: [], trees: [] },
  "@agentclientprotocol/sdk": { versions: ["2.1.0"], omitDebugMaps: true, sources: [], trees: [] },
  "@earendil-works/pi-tui": { versions: ["1.4.0"], omitDebugMaps: true, sources: [], trees: [] },

  openai: { versions: ["7.30.1", "7.47.0"], omitDebugMaps: true, sources: ["src"], trees: [] },
  zod: { versions: ["4.6.5", "4.6.7"], omitDebugMaps: true, sources: ["src"], trees: [] },
  "@anthropic-ai/sdk": {
    versions: ["0.132.1", "0.137.0"],
    omitDebugMaps: true,
    sources: ["src"],
    trees: [],
  },
  "@mistralai/mistralai": {
    versions: ["3.2.0"],
    sources: ["src"],
    trees: [
      "tests",
      "examples",
      "packages/mistralai-azure/examples",
      "packages/mistralai-gcp/examples",
    ],
  },
  pino: { versions: ["9.14.0"], sources: [], trees: ["test", "examples", "benchmarks"] },
  "pino-std-serializers": { versions: ["7.1.0"], sources: [], trees: ["test"] },
  "sonic-boom": { versions: ["4.2.1"], sources: [], trees: ["test"] },
  "process-warning": {
    versions: ["5.1.0"],
    sources: [],
    trees: ["test", "examples", "benchmarks"],
  },
  "quick-format-unescaped": { versions: ["4.0.4"], sources: [], trees: ["test"] },
  reusify: { versions: ["1.1.0"], sources: [], trees: ["benchmarks"] },
  retry: { versions: ["0.13.1"], sources: [], trees: ["example"] },
};

/** Trim only a private installed node_modules tree, before sealing or hashing. */
export function pruneDesktopRuntime(modules) {
  let files = 0;
  let bytes = 0;
  const within = (relative, trees) => trees.some((tree) => relative.startsWith(`${tree}/`));
  const packages = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === ".bin") {
        continue;
      }
      const child = path.join(directory, entry.name);
      if (entry.name.startsWith("@")) {
        packages(child);
      } else {
        visit(child, child);
      }
    }
  };
  const visit = (directory, packageRoot, inheritedRules) => {
    let rules = inheritedRules;
    if (directory === packageRoot) {
      const manifest = path.join(packageRoot, "package.json");
      if (fs.existsSync(manifest)) {
        const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
        const candidate = Object.hasOwn(developmentFiles, pkg.name)
          ? developmentFiles[pkg.name]
          : undefined;
        rules = candidate?.versions.includes(pkg.version) ? candidate : undefined;
      }
    }
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      const relative = path.relative(packageRoot, file).split(path.sep).join("/");
      // Plugins own their assets, including sources and examples used as data.
      if (relative === "extensions" || relative === "dist/extensions") {
        continue;
      }
      if (entry.isDirectory()) {
        if (entry.name === "node_modules") {
          packages(file);
        } else {
          visit(file, packageRoot, rules);
        }
        if (fs.readdirSync(file).length === 0) {
          fs.rmdirSync(file);
        }
      } else if (entry.isFile()) {
        if (
          /\.md$/i.test(entry.name) ||
          entry.name === "package.json" ||
          /^(?:(?:un)?licen[cs]e|notice|copying|copyright|authors)(?:[.-]|$)/i.test(entry.name)
        ) {
          continue;
        }
        // Keep first-party maps and unknown packages intact. The audited SDKs
        // ship compiled entry points and use adjacent maps only for debugging.
        const sdkMap =
          rules?.omitDebugMaps &&
          /\.[cm]?js\.map$/.test(entry.name) &&
          fs.existsSync(file.slice(0, -4));
        const declaration = /\.d\.(?:ts|mts|cts)(?:\.map)?$/.test(entry.name);
        const development =
          rules &&
          (within(relative, rules.trees) ||
            (within(relative, rules.sources) && /\.(?:ts|mts|cts)$/.test(entry.name)));
        if (declaration || development || sdkMap) {
          bytes += fs.statSync(file).size;
          fs.unlinkSync(file);
          files++;
        }
      }
    }
  };
  packages(modules);
  console.error(`Trimmed desktop runtime: ${files} development files, ${bytes} bytes`);
  return { files, bytes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  pruneDesktopRuntime(process.argv[2]);
}
