import fs from "node:fs";
import path from "node:path";
import { relativePluginPathInsideRootSync } from "./path-safety.js";
import type { PluginSourceCaptureStorage } from "./plugin-instance-invocation.types.js";
import {
  createPluginNativeReferenceValidator,
  linkPluginNativeReference,
} from "./plugin-native-reference.js";
import type {
  PluginNativeArtifactFact,
  PluginNativeNamespaceFact,
} from "./plugin-source-admission.types.js";
import type { pluginSourceCaptureDirectory } from "./plugin-source-capture-context.js";

export type PluginRecoveryCopyInput = {
  rootDir: string;
  boundaryRoot: string;
  references?: ReadonlyMap<string, PluginNativeArtifactFact>;
  namespaces?: ReadonlyMap<string, PluginNativeNamespaceFact>;
  measureBytes: boolean;
};
export type PluginRecoveryCaptureInput = PluginRecoveryCopyInput & {
  storage: PluginSourceCaptureStorage;
  directory?: ReturnType<typeof pluginSourceCaptureDirectory.getStore>;
};

// This hot path forks an already admitted private tree in the preparation worker.
// Avoid cpSync's repeated path checks per ordinary file. Native references and
// links still go through the shared recovery filter, as do all Windows junctions.
export function forkPluginRecoveryTree(...args: Parameters<typeof fs.cpSync>) {
  const [from, to, options] = args;
  if (
    process.platform !== "darwin" ||
    typeof from !== "string" ||
    typeof to !== "string" ||
    !options?.filter
  ) {
    fs.cpSync(...args);
    return;
  }
  const pending: [string, string][] = [[from, to]];
  while (pending.length) {
    const [source, target] = pending.pop()!;
    if (!options.filter(source, target)) {
      continue;
    }
    if (target !== to) {
      fs.mkdirSync(target, { mode: 0o700 });
    }
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
      const input = path.join(source, entry.name);
      const output = path.join(target, entry.name);
      if (entry.isDirectory()) {
        pending.push([input, output]);
      } else if (entry.isFile()) {
        if (options.filter(input, output)) {
          fs.copyFileSync(input, output, fs.constants.COPYFILE_EXCL);
        }
      } else {
        fs.cpSync(input, output, options);
      }
    }
  }
}
/** Sync forks and broker-owned async recovery use the same link and native admission policy. */
export function* copyPluginRecoveryFiles(
  input: PluginRecoveryCopyInput,
  directory: string,
): Generator<Parameters<typeof fs.cpSync>, number, void> {
  const { rootDir, boundaryRoot, references, namespaces } = input;
  const fileReferenceTargets = new Map<string, PluginNativeArtifactFact>();
  let copiedBytes = 0;
  yield [
    boundaryRoot,
    directory,
    {
      recursive: true,
      verbatimSymlinks: true,
      filter: (from, to) => {
        const fact = references?.get(from);
        if (!fact) {
          const entry = fs.lstatSync(from);
          if (input.measureBytes && entry.isFile()) {
            copiedBytes += entry.size;
          }
          if (entry.isSymbolicLink()) {
            const target = fs.readlinkSync(from);
            const relative = path.isAbsolute(target)
              ? relativePluginPathInsideRootSync(boundaryRoot, target)
              : undefined;
            if (relative !== undefined) {
              // Windows junctions must stop pointing at the seed before it is retired.
              fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
              fs.symlinkSync(
                path.relative(path.dirname(to), path.join(directory, relative)),
                to,
                fs.statSync(from).isDirectory() ? "junction" : "file",
              );
              return false;
            }
          }
          return true;
        }
        if (linkPluginNativeReference(fact.capturedPath, to, fact) !== "symlink") {
          fileReferenceTargets.set(to, fact);
        }
        return false;
      },
    },
  ];
  const assertReference = createPluginNativeReferenceValidator(directory, rootDir);
  for (const [target, fact] of fileReferenceTargets) {
    assertReference(target, fact, namespaces!.get(fact.namespace)!);
  }
  return copiedBytes;
}
