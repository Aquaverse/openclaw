import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  createRootFileCopyBatchSync,
  createRootFileOpenBatchSync,
  type RootFileCopyBatchSync,
  type RootFileOpenBatchSync,
} from "@openclaw/fs-safe/advanced";
import { hasErrnoCode } from "../infra/errno.js";
import { isPathInside, normalizeWindowsPathPreservingCase } from "../infra/path-guards.js";
import { getPluginGenerationMetrics } from "./plugin-generation-metrics.js";
import type { createPluginGenerationReceipt } from "./plugin-generation-receipt.js";
import type { PluginSourceCustodyFork } from "./plugin-generation-source-lookup.js";
import { acquirePluginSource, createPluginSourceValidationError } from "./plugin-instance-error.js";
import type { createPluginNativeAdmission } from "./plugin-native-admission.js";
import type { createPluginSourceCapture } from "./plugin-package-metadata-capture.js";
import {
  hashPluginSourceFile,
  copyPluginSourceFile,
  type inspectPluginCaptureSource,
} from "./plugin-source-file.js";
import {
  readPluginSourceDirectory,
  type PluginCapturedSourceFact,
} from "./plugin-source-verification.js";

function directoryStamp(stat: fs.BigIntStats) {
  return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs].join(":");
}

/** Publish only verified dependency links; real nested installs keep their own bytes. */
export function linkPluginGenerationDependency(
  link: string,
  target: string,
  pendingTarget?: string,
): boolean {
  const entry = fs.lstatSync(link, { throwIfNoEntry: false });
  if (pendingTarget && (entry || !fs.lstatSync(pendingTarget).isDirectory())) {
    throw new Error(`Pending dependency link does not own an empty destination: ${link}`);
  }
  if (entry && !entry.isSymbolicLink()) {
    return false;
  }
  if (
    entry &&
    path.resolve(path.dirname(link), fs.readlinkSync(link)) === target &&
    fs.statSync(link, { throwIfNoEntry: false })
  ) {
    return false;
  }
  acquirePluginSource(() => fs.mkdirSync(path.dirname(link), { recursive: true, mode: 0o700 }));
  if (process.platform === "win32") {
    if (entry) {
      // MoveFileEx cannot replace a directory junction. Unlink only the reparse point.
      if (!fs.lstatSync(link).isSymbolicLink()) {
        throw new Error(`Dependency link became a real entry: ${link}`);
      }
      acquirePluginSource(() => fs.unlinkSync(link));
    }
    acquirePluginSource(() => fs.symlinkSync(target, link, "junction"));
  } else {
    const staged = `${link}.${randomUUID()}.tmp`;
    try {
      acquirePluginSource(() => {
        fs.symlinkSync(path.relative(path.dirname(link), target), staged, "junction");
        fs.renameSync(staged, link);
      });
    } finally {
      fs.rmSync(staged, { force: true });
    }
  }
  const normalize = (value: string) =>
    process.platform === "win32" ? normalizeWindowsPathPreservingCase(value) : value;
  if (
    !fs.lstatSync(link).isSymbolicLink() ||
    (pendingTarget
      ? normalize(path.resolve(path.dirname(link), fs.readlinkSync(link))) !==
          normalize(path.resolve(target)) ||
        normalize(fs.realpathSync(pendingTarget)) !== normalize(pendingTarget)
      : fs.realpathSync(link) !== fs.realpathSync(target))
  ) {
    throw new Error(`Dependency link does not resolve to its captured target: ${link}`);
  }
  if (entry) {
    process.emitWarning(`Replacing plugin dependency link ${link}`);
  }
  return true;
}

/** Native child imports can follow host identity without borrowing parent resolver hooks. */
function linkPluginGenerationHostModule(link: string, target: string): boolean {
  if (fs.lstatSync(link, { throwIfNoEntry: false })) {
    return false;
  }
  fs.mkdirSync(path.dirname(link), { recursive: true, mode: 0o700 });
  try {
    fs.symlinkSync(target, link, "file");
    return true;
  } catch (error) {
    // Directory junctions can work where file links are denied. Keep the
    // existing parent redirect; never copy a second SDK graph.
    if (!["EPERM", "EACCES", "ENOSYS", "ENOTSUP"].some((code) => hasErrnoCode(error, code))) {
      throw error;
    }
    return false;
  }
}

/**
 * Native Workers do not inherit the parent resolver. Link a captured relative import
 * to the canonical host module instead of capturing another SDK identity.
 */
export function linkBundledSharedModule(
  link: string,
  shared: string,
  additions: Set<string>,
  hostModuleLinks: Set<string>,
): void {
  if (linkPluginGenerationHostModule(link, shared)) {
    additions.add(link);
  }
  // Recovery can already contain the link; denied links still allow asset capture.
  if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) {
    hostModuleLinks.add(link);
  }
}

export function createPluginSourceLinkCapture() {
  const links = new Set<string>();
  return {
    defer(
      filename: string,
      root: string,
      source: string,
      entry: fs.BigIntStats,
      originalSource = true,
    ): boolean {
      if (
        !entry.isSymbolicLink() ||
        isPathInside(
          root,
          acquirePluginSource(() => fs.realpathSync(filename), originalSource),
        )
      ) {
        return false;
      }
      links.add(source);
      return true;
    },
    contains: (filename: string) => [...links].some((link) => isPathInside(link, filename)),
  };
}

/** Capture each selected package file once, retaining its source facts and ordered receipt. */
export function createPluginGenerationFileCapture({
  boundary,
  destination,
  directory,
  packageKind,
  outputRoot,
  capturedPaths,
  capturedDirectories,
  listings,
  cloneFiles,
  cloneDirectories,
  hostModuleLinks,
  originalSources,
  hardlinkedSources,
  sourceCapture,
  sourceLinks,
  deferExternalLinks,
  nativeAdmission,
  sourceOnly = false,
  retainedSnapshotSource = false,
  receipt,
  retained,
  sourceFacts,
  executionAliases,
  executionSources,
  onPackageMetadata,
}: {
  boundary: string;
  destination: string;
  directory: string;
  packageKind: "package" | "dependency";
  outputRoot?: string;
  capturedPaths: Map<string, string>;
  capturedDirectories: Set<string>;
  hostModuleLinks?: ReadonlySet<string>;
  originalSources: Map<string, string>;
  hardlinkedSources: Set<string>;
  sourceCapture: Pick<ReturnType<typeof createPluginSourceCapture>, "additions">;
  sourceLinks: ReturnType<typeof createPluginSourceLinkCapture>;
  deferExternalLinks: boolean;
  nativeAdmission: ReturnType<typeof createPluginNativeAdmission>;
  sourceOnly?: boolean;
  retainedSnapshotSource?: boolean;
  receipt: ReturnType<typeof createPluginGenerationReceipt>;
  retained?: PluginSourceCustodyFork;
  listings?: PluginSourceCustodyFork["listings"];
  cloneDirectories?: ReadonlySet<string>;
  cloneFiles?: Map<string, fs.BigIntStats>;
  sourceFacts?: Map<string, PluginCapturedSourceFact>;
  executionAliases: Map<string, string>;
  executionSources: Map<string, string>;
  onPackageMetadata: (source: string, target: string) => void;
}) {
  const { additions } = sourceCapture;
  const desktopUid =
    retained &&
    process.platform === "darwin" &&
    process.env.OPENCLAW_LAUNCHD_LABEL === "ai.pepio" &&
    process.getuid
      ? BigInt(process.getuid())
      : undefined;
  const ancestors = new Set<string>();
  type SelectedFile = ReturnType<typeof inspectPluginCaptureSource>;
  function* copy(
    source: string,
    target: string,
    copyFile: RootFileCopyBatchSync["copyFile"],
    openFile: RootFileOpenBatchSync["openFile"],
    realParent?: string,
    sourceEntry?: fs.BigIntStats,
    selected?: SelectedFile,
    packageMember = path.relative(destination, target),
    relative = path.relative(directory, target),
    parentIsCanonical = false,
  ): Generator<void, void, void> {
    // One step per visited entry bounds directory traversal as well as file copying.
    yield;
    const metrics = getPluginGenerationMetrics();
    // Metadata can precede its package body; promotion never replaces those captured bytes.
    // Descendants already have a normalized absolute path from the parent walk.
    const sourcePath = realParent && path.isAbsolute(source) ? source : path.resolve(source);
    if (capturedPaths.get(sourcePath) === target || hostModuleLinks?.has(target)) {
      return;
    }
    // Selected files enter the first synchronous batch immediately after inspection.
    // Never reuse that metadata across a host yield or for a recursive child.
    const prepared = selected ? selected.prepared : nativeAdmission.resolvePreparedSource(source);
    const input = prepared?.path ?? source;
    const inputBoundary = prepared?.boundary ?? boundary;
    // Directory recursion shares child metadata and the real parent; only links need a path walk.
    const entry =
      !prepared && realParent
        ? (sourceEntry ?? acquirePluginSource(() => fs.lstatSync(input, { bigint: true })))
        : undefined;
    const ordinary = entry && !entry.isSymbolicLink();
    const real =
      selected?.real ??
      (ordinary
        ? parentIsCanonical || path.dirname(input) === realParent
          ? input
          : path.join(realParent!, path.basename(input))
        : acquirePluginSource(() => fs.realpathSync(input), !prepared));
    const retainedNative = nativeAdmission.isRetainedReference(source, real);
    if (!isPathInside(inputBoundary, real) && !retainedNative) {
      throw createPluginSourceValidationError(
        `Plugin source link leaves its package: ${path.relative(boundary, source)}. Declare shared code as a package dependency.`,
        !prepared,
      );
    }
    if (!prepared && outputRoot && isPathInside(outputRoot, real)) {
      return;
    }
    const stat =
      selected?.stat ??
      (ordinary
        ? entry
        : acquirePluginSource(() => fs.statSync(real, { bigint: true }), !prepared));
    const captured = capturedPaths.get(real);
    capturedPaths.set(sourcePath, target);
    originalSources.set(target, sourcePath);
    // SDK companion loaders receive copied paths; those exact aliases retain this owner.
    capturedPaths.set(target, target);
    if (!capturedPaths.has(real)) {
      capturedPaths.set(real, target);
    }
    // Receipts cover copied empty directories as well as file contents.
    receipt.marker(`${stat.isDirectory() ? "directory" : "file"}\0${packageMember}\0`);
    if (stat.isDirectory()) {
      capturedDirectories.add(target);
      if (ancestors.has(real)) {
        throw createPluginSourceValidationError(
          `Plugin source contains a directory cycle: ${source}`,
          !prepared,
        );
      }
      ancestors.add(real);
      // Restore already admitted these private directories. Still enumerate
      // the source and verify every file against the receipt below.
      if (cloneDirectories?.has(relative)) {
        if (metrics) {
          metrics.cacheDirectories++;
        }
      } else {
        fs.mkdirSync(target, { recursive: true, mode: 0o700 });
      }
      // Reuse the worker's sorted names only for the same unchanged source directory. Changed directories
      // are enumerated again and the host still verifies every file against its receipt.
      const scanStart = metrics ? performance.now() : 0;
      const listing = retained?.listings?.get(real);
      const stamp = listing || listings ? directoryStamp(stat) : undefined;
      const reuse = listing && listing.stamp === stamp;
      const names = reuse ? listing.names : readPluginSourceDirectory(real, !prepared);
      if (metrics) {
        metrics[reuse ? "directoryReuse" : "directoryReads"]++;
        metrics.scanMs += performance.now() - scanStart;
      }
      if (stamp !== undefined) {
        listings?.set(real, { stamp, names });
      }
      // readdir supplies single components. Resolve each parent once, including
      // roots with a trailing separator. Links still follow full boundary checks.
      const sourcePrefix = sourcePath.endsWith(path.sep) ? sourcePath : sourcePath + path.sep;
      const canonicalChildren = sourcePath === real && source === input;
      const targetPrefix = target.endsWith(path.sep) ? target : target + path.sep;
      for (const name of names) {
        const childSource = sourcePrefix + name;
        const childInput = source === input ? childSource : path.join(input, name);
        const childEntry =
          deferExternalLinks && !nativeAdmission.isRetainedReference(childSource)
            ? acquirePluginSource(() => fs.lstatSync(childInput, { bigint: true }), !prepared)
            : undefined;
        if (
          !childEntry ||
          !sourceLinks.defer(childInput, inputBoundary, childSource, childEntry, !prepared)
        ) {
          // The validated directory listing supplies single names. Extend both receipt
          // paths without re-resolving two absolute roots for every dependency.
          yield* copy(
            childSource,
            targetPrefix + name,
            copyFile,
            openFile,
            real,
            childEntry,
            undefined,
            packageMember ? packageMember + path.sep + name : name,
            relative ? relative + path.sep + name : name,
            canonicalChildren,
          );
        } else {
          yield;
        }
      }

      ancestors.delete(real);
    } else if (stat.isFile()) {
      if (metrics) {
        metrics[packageKind === "package" ? "packageFiles" : "dependencyFiles"]++;
      }
      if (stat.nlink > 1n) {
        hardlinkedSources.add(target);
      }
      if (!realParent) {
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      }
      // Register before copying or admission can fail: known aliases must remain
      // rejected by the acquisition owner even when the first attempt is incomplete.
      additions.add(target);
      const retainedFile = retained?.files.get(relative);
      const retainedReference = retained?.source.native?.references.has(target);
      if (
        metrics &&
        !retainedSnapshotSource &&
        !prepared &&
        !captured &&
        (!retainedFile || retainedReference)
      ) {
        metrics.originalBytes += Number(stat.size);
      }
      if (retainedReference) {
        // The fork owns this validated reference; the new lease must admit its own native owner.
        fs.unlinkSync(target);
      }
      const packageMetadata = path.basename(target) === "package.json";
      const native = sourceOnly
        ? undefined
        : nativeAdmission.materialize(real, inputBoundary, target, stat, source);
      let cloneStat: fs.BigIntStats | undefined;
      let copiedContent: PluginCapturedSourceFact | undefined;
      if (!native && retainedFile && !retainedReference) {
        // The receipt verifies the private copy against these retained content facts.
        if (metrics) {
          metrics.reusedFiles++;
        }
        // A retained copy has its own inode. Pin the destination (never the
        // original) for Darwin's no-follow open and full receipt comparison.
        if (desktopUid !== undefined) {
          const destinationStat = fs.lstatSync(target, { bigint: true });
          if (
            destinationStat.isFile() &&
            destinationStat.nlink === 1n &&
            (destinationStat.mode & 0o077n) === 0n &&
            destinationStat.uid === desktopUid
          ) {
            cloneStat = destinationStat;
            if (metrics) {
              metrics.retainedPinnedFiles++;
            }
          }
        }
        copiedContent = retainedFile;
      } else if (!native && cloneFiles?.size && !packageMetadata) {
        // The worker receipt compares the private clone against freshly pinned
        // installation bytes before the host can import it. Never trust timestamps.
        cloneStat = cloneFiles.get(relative);
        if (
          !cloneStat ||
          Number(cloneStat.mode & 0o7777n) !== (0o600 | Number(stat.mode & 0o100n))
        ) {
          throw new Error("Desktop plugin file set or permissions changed");
        }
        cloneFiles.delete(relative);
        copiedContent = hashPluginSourceFile(
          real,
          inputBoundary,
          undefined,
          undefined,
          openFile,
          undefined,
          stat,
        );
        if (metrics) {
          metrics.cacheFiles++;
        }
      } else if (!native) {
        // A second filename for a prefetched entry retains its first bytes.
        const started = metrics ? performance.now() : 0;
        copiedContent = copyPluginSourceFile(
          captured ?? real,
          captured ? directory : inputBoundary,
          target,
          {
            hashCopiedContent: true,
            copyFile,
            openFile,
            ...(captured ? { preserveSourceMode: true } : {}),
          },
        );
        if (metrics) {
          metrics.copyMs += performance.now() - started;
        }
      }
      const compiledSource =
        !sourceOnly && /\.(?:[cm]?tsx?|jsx)$/u.test(target) && !/\.d\.[cm]?ts$/u.test(target);
      receipt.file(
        {
          target: native?.path ?? target,
          boundary: native?.boundary ?? directory,
          sizeBytes: Number(stat.size),
          native: native !== undefined,
          onSource:
            compiledSource && !executionSources.has(relative)
              ? (sourceText) => executionSources.set(relative, sourceText)
              : undefined,
          cloneStat,
          prepared: native?.content ?? copiedContent,
          onContent: (content) => {
            native?.record(content);
            sourceFacts?.set(relative, {
              ...content,
              mode: 0o600 | Number(stat.mode & 0o100n),
            });
          },
        },
        openFile,
      );
      if (compiledSource) {
        if (!executionAliases.has(relative)) {
          // Node's ESM-to-CJS bridge requires an existing .js execution path.
          // Publish it with admitted bytes; load hooks own the compiled contents.
          const alias = path.join(".compiled", `${relative}.js`);
          const output = path.join(directory, alias);
          fs.mkdirSync(path.dirname(output), { recursive: true, mode: 0o700 });
          fs.writeFileSync(output, "", { flag: "wx", mode: 0o600 });
          executionAliases.set(relative, alias);
        }
      }
      if (packageMetadata) {
        onPackageMetadata(source, target);
      }
    } else {
      throw createPluginSourceValidationError(
        `Plugin build input is not a regular file: ${source}`,
        !prepared,
      );
    }
  }
  const capture = (source: string, target: string): void => {
    using batch = createRootFileCopyBatchSync();
    using opened = createRootFileOpenBatchSync();
    // Synchronous consumers retain one batch for the complete recursive copy.
    const steps = copy(source, target, batch.copyFile.bind(batch), opened.openFile.bind(opened));
    while (!steps.next().done) {
      // Drain the same acquisition steps without yielding to the host.
    }
  };
  return Object.assign(capture, {
    *steps(source: string, target: string, selected?: SelectedFile): Generator<void, void, void> {
      let copyFile: RootFileCopyBatchSync["copyFile"];
      let openFile: RootFileOpenBatchSync["openFile"];
      const entries = copy(
        source,
        target,
        (...args) => copyFile(...args),
        (...args) => openFile(...args),
        undefined,
        undefined,
        selected,
      );
      try {
        let done = false;
        while (!done) {
          // A verified clone normally needs neither a copy nor a fallback root open.
          let batch: RootFileCopyBatchSync | undefined;
          let opened: RootFileOpenBatchSync | undefined;
          copyFile = (options) => (batch ??= createRootFileCopyBatchSync()).copyFile(options);
          openFile = (options) => (opened ??= createRootFileOpenBatchSync()).openFile(options);
          try {
            for (let count = 0; count < 32; count++) {
              if (entries.next().done) {
                done = true;
                break;
              }
            }
          } finally {
            opened?.close();
            batch?.close();
          }
          // No pinned fs-safe root survives an actual asynchronous host yield.
          if (!done) {
            yield;
          }
        }
      } finally {
        entries.return();
      }
    },
  });
}
