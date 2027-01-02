import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as fsSafe from "@openclaw/fs-safe/advanced";
import { FsSafeError } from "@openclaw/fs-safe/errors";
import { afterEach, expect, it, vi } from "vitest";
import { useAutoCleanupTempDirTracker } from "../../test/helpers/temp-dir.js";
import {
  copyPluginSourceFile,
  hashPluginSourceFile,
  pluginSourceStatIdentity,
} from "./plugin-source-file.js";

vi.mock("@openclaw/fs-safe/advanced", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@openclaw/fs-safe/advanced")>()),
}));

const dirs = useAutoCleanupTempDirTracker(afterEach);
afterEach(() => vi.restoreAllMocks());

function fixture(bytes = Buffer.from("captured")) {
  const root = fs.realpathSync(dirs.make("plugin-small-copy-"));
  const source = path.join(root, "input.js");
  fs.mkdirSync(path.join(root, "capture"));
  fs.writeFileSync(source, bytes, { mode: 0o755 });
  const target = path.join(root, "capture", "input.js");
  const copy = () => copyPluginSourceFile(source, root, target, { hashCopiedContent: true });
  return { root, source, target, bytes, copy };
}

it("copies small files through owned descriptors with the same bytes, identity and mode", () => {
  const { source, target, bytes, copy } = fixture();
  const admitted = fs.statSync(source, { bigint: true });
  const create = vi.spyOn(fsSafe, "createFileSync");
  const reads = vi.spyOn(fs, "readSync");
  const copied = copy();
  const destination = create.mock.results[0]?.value.fd;
  expect(destination).toBeDefined();
  expect(reads.mock.calls.filter(([fd]) => fd === destination)).toHaveLength(0);
  expect(copied).toEqual({
    contentHash: createHash("sha256").update(bytes).digest("hex"),
    sizeBytes: bytes.length,
    sourceIdentity: pluginSourceStatIdentity(admitted),
  });
  expect(fs.statSync(target).ino).not.toBe(fs.statSync(source).ino);
  if (process.platform !== "win32") {
    expect(fs.statSync(target).mode & 0o777).toBe(0o700);
  }
  fs.writeFileSync(source, "edited");
  expect(fs.readFileSync(target)).toEqual(bytes);
});

it.each([0, 512, 2_000_001])(
  "verifies %i bytes against an independent digest and receipt",
  (size) => {
    const { source, root, bytes } = fixture(Buffer.alloc(size, 0xab));
    const receipt = createHash("sha256");
    expect(hashPluginSourceFile(source, root, receipt)).toEqual({
      contentHash: createHash("sha256").update(bytes).digest("hex"),
      sizeBytes: size,
    });
    expect(receipt.digest("hex")).toBe(
      createHash("sha256").update(String(size)).update("\0").update(bytes).digest("hex"),
    );
  },
);

it.skipIf(process.platform !== "darwin")(
  "hashes non-executable medium JS during its bounded transfer",
  () => {
    const { source, target, bytes, copy } = fixture(Buffer.alloc(128 * 1024, "x"));
    fs.chmodSync(source, 0o644);
    const transfer = vi.spyOn(fsSafe, "copyFileDescriptorSync");
    expect(copy()).toMatchObject({
      contentHash: createHash("sha256").update(bytes).digest("hex"),
      sizeBytes: bytes.length,
    });
    expect(transfer).toHaveBeenCalledOnce();
    expect(fs.readFileSync(target)).toEqual(bytes);
    expect(fs.statSync(target).mode & 0o777).toBe(0o600);
  },
);

it("refuses source growth during the bounded transfer", () => {
  const { source, copy } = fixture();
  const write = fs.writeSync;
  let changed = false;
  vi.spyOn(fs, "writeSync").mockImplementation((...args) => {
    if (!changed) {
      changed = true;
      fs.appendFileSync(source, "more");
    }
    return Reflect.apply(write, fs, args);
  });
  expect(copy).toThrow("Plugin source changed");
});

it.each(["leaf", "parent", "hardlink"])("refuses substituted destination %s", (change) => {
  const { target: destination, copy } = fixture();
  const transfer = fsSafe.copyFileDescriptorSync;
  vi.spyOn(fsSafe, "copyFileDescriptorSync").mockImplementation((source, target, options) => {
    if (change === "hardlink") {
      fs.linkSync(destination, `${destination}.alias`);
    } else {
      const replaced = change === "parent" ? path.dirname(destination) : destination;
      fs.renameSync(replaced, `${replaced}.original`);
      if (change === "parent") {
        fs.mkdirSync(replaced);
      }
      fs.writeFileSync(destination, "foreign");
    }
    return transfer(source, target, options);
  });
  expect(copy).toThrow();
  if (change !== "hardlink") {
    expect(fs.readFileSync(destination, "utf8")).toBe("foreign");
  }
});

it("preserves disk-full diagnostics and does not retry descriptor transfer", () => {
  const { copy } = fixture();
  const cause = Object.assign(new Error("capture filesystem is full"), { code: "ENOSPC" });
  const failure = new FsSafeError("helper-failed", "descriptor copy failed", { cause });
  const transfer = vi.spyOn(fsSafe, "copyFileDescriptorSync").mockImplementation(() => {
    throw failure;
  });
  expect(copy).toThrow("capture filesystem is full");
  expect(transfer).toHaveBeenCalledOnce();
  expect(copy).toThrow(expect.objectContaining({ code: "already-exists" }));
  expect(transfer).toHaveBeenCalledOnce();
});

it("admits Windows copies through the native spelling of an aliased root", () => {
  const { root, source, target } = fixture(Buffer.alloc(128 * 1024, 1));
  // A symlink stands in for an 8.3 alias: its native realpath differs from its spelling.
  const alias = `${root}-alias`;
  fs.symlinkSync(root, alias, "dir");
  vi.spyOn(process, "platform", "get").mockReturnValue("win32");
  const copyFile = vi.fn<typeof fsSafe.copyRootFileSync>(() => {
    throw new FsSafeError("path-mismatch", "fixture stop");
  });

  expect(() =>
    copyPluginSourceFile(path.join(alias, "input.js"), alias, target, { copyFile }),
  ).toThrow("fixture stop");
  expect(copyFile.mock.calls[0]?.[0].source).toEqual({
    rootPath: root,
    absolutePath: source,
  });
  fs.unlinkSync(alias);
});

it("hashes the admitted file without restatting it and still detects growth", () => {
  const { source, root, bytes } = fixture();
  const reads = vi.spyOn(fs, "readSync");
  const stat = vi.spyOn(fs, "fstatSync");
  const open: typeof fsSafe.openRootFileSync = (params) => {
    const opened = fsSafe.openRootFileSync(params);
    stat.mockClear();
    return opened;
  };
  expect(hashPluginSourceFile(source, root, undefined, undefined, open)).toEqual({
    sizeBytes: bytes.length,
    contentHash: createHash("sha256").update(bytes).digest("hex"),
  });
  expect(stat).not.toHaveBeenCalled();
  expect(reads).toHaveBeenCalledTimes(1);
  expect(() =>
    hashPluginSourceFile(source, root, undefined, undefined, (params) => {
      const opened = open(params);
      fs.appendFileSync(source, "more");
      return opened;
    }),
  ).toThrow("Plugin source changed");
});

it.skipIf(process.platform !== "darwin")(
  "pins desktop reads to the scanned file and rejects replaced paths",
  () => {
    const { source, root, copy, target } = fixture();
    copy();
    const fallback = vi.fn((): never => {
      throw new Error("unexpected repeated path walk");
    });
    const pinned = fs.lstatSync(target, { bigint: true });
    const read = () =>
      hashPluginSourceFile(target, root, undefined, undefined, fallback, undefined, pinned);
    const resolve = vi.spyOn(path, "resolve");
    const result = read();
    const resolutions = resolve.mock.calls.length;
    resolve.mockRestore();
    expect(resolutions).toBe(0);
    expect(result.contentHash).toBe(hashPluginSourceFile(source, root).contentHash);
    expect(fallback).not.toHaveBeenCalled();
    for (const alias of ["/./", "//", "/child/../"]) {
      expect(() =>
        hashPluginSourceFile(
          root + alias + path.relative(root, target),
          root,
          undefined,
          undefined,
          fallback,
          undefined,
          pinned,
        ),
      ).toThrow("unexpected repeated path walk");
    }
    const moved = path.join(root, "moved");
    fs.renameSync(path.dirname(target), moved);
    fs.symlinkSync(moved, path.dirname(target));
    expect(read).toThrow();
    fs.unlinkSync(path.dirname(target));
    fs.mkdirSync(path.dirname(target));
    fs.copyFileSync(source, target);
    expect(read).toThrow();
    expect(() =>
      hashPluginSourceFile(target, moved, undefined, undefined, fallback, undefined, pinned),
    ).toThrow();
  },
);
