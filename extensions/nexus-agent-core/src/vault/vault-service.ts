// Personal file vault service (Vault design 5.2 write protocol and 5.6 local import).
// The kernel (src/store/vault-ledger.ts, vault-maintenance-ledger.ts) does every synchronous transaction; this module
// moves the bytes between R / W / P / C and delegates recovery, reclaim, purge, and maintenance to vault-lifecycle. Rules:
//   * no write transaction ever spans an await - each kernel call is its own transaction, bytes move in between;
//   * every physical delete is preceded by a kernel ownership check (`vaultRecoverCheck`, `vaultReclaimClaim`), and a
//     delete of an absent key is success, so every step can be repeated after a crash;
//   * a reservation owned by a writer that is still running in THIS process (`inflight`) is never recovered from under it;
//   * the vault never registers a process incarnation: the plugin service does that once at start and hands the id in.
import { randomBytes } from "node:crypto";
import type { StoreOperationName, StoreOperations } from "../store/contract.js";
import type { Principal } from "../store/types.js";
import {
  normalizeVaultFolder,
  normalizeVaultName,
  vaultObjectKey,
  vaultStagingKey,
  type VaultCollection,
  type VaultFileDraft,
  type VaultFileRecord,
  type VaultLimits,
  type VaultQuotaScope,
  type VaultRestoreVersionOutcome,
  type VaultSensitivity,
  type VaultSource,
} from "../store/vault-types.js";
import { createChatMediaIngest, createReplyFileIngest } from "./vault-chat-media.js";
import { createVaultExtractor, type VaultExtractConfig } from "./vault-extract.js";
import type { VaultFileStore } from "./vault-file-store.js";
import {
  ImportChangedError,
  openImportSource,
  type ImportGuardConfig,
  type ImportRefusal,
} from "./vault-import.js";
import { createVaultLifecycle } from "./vault-lifecycle.js";
import { classifyVaultName, sniffVaultMime } from "./vault-rules.js";
import { TooLargeError, writeStaging } from "./vault-staging.js";

export type { VaultMaintainReport, VaultPurgeOutcome } from "./vault-lifecycle.js";

type VaultOperationName = Extract<StoreOperationName, `vault${string}`>;
/** Exactly the vault slice of the store host; `TaskStore` is assignable to it. */
export type VaultStore = {
  [K in VaultOperationName]: (
    input: StoreOperations[K]["input"],
  ) => Promise<Awaited<StoreOperations[K]["output"]>>;
};

export type VaultConfig = {
  limits: VaultLimits;
  /** `null`: an inbox file waits for the user instead of expiring on its own. */
  inboxRetentionMs: number | null;
  trashRetentionMs: number;
  reservationTtlMs: number;
  /** Refuse a write when the volume would drop below this many free bytes (the disk is shared with the user). */
  minFreeBytes: number;
  reservationRetentionMs: number;
  tombstoneRetentionMs: number;
  receiptHashRetentionMs: number;
  /** Objects younger than this are not reclaimed by maintenance (reclaim must not race a finishing reservation). */
  reclaimGraceMs: number;
  import: ImportGuardConfig;
  /**
   * Where the host keeps media that arrives with a chat message. Only files below this directory are accepted by
   * `ingestChatMedia`, so a hook payload can never point the vault at an arbitrary path. Absent: chat intake is off.
   */
  chatMediaRoot?: string;
  /** Versions kept per file when content is replaced (default VAULT_KEEP_VERSIONS). */
  keepVersions?: number;
  /** Text extraction (F2). Absent or `enabled: false`: no jobs are queued or run and nothing is ever searchable by content. */
  extract?: VaultExtractConfig;
};

export type VaultChangeEvent = {
  ownerId: string;
  fileId: string;
  action: "imported" | "discarded" | "purged" | "damaged" | "replaced" | "extracted";
  collection?: VaultCollection;
};

export type VaultServiceDeps = {
  getStore: () => Promise<VaultStore>;
  files: VaultFileStore;
  /** The incarnation the plugin service registered at start. */
  incarnationId: () => string;
  incarnationGoneEnabled: boolean;
  config: () => VaultConfig;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  newId?: (prefix: string) => string;
  workerLeaseMs?: number;
  onChanged?: (event: VaultChangeEvent) => void;
  logger?: { warn: (message: string) => void; info?: (message: string) => void };
};

export type VaultBytes = Uint8Array | AsyncIterable<Uint8Array> | Iterable<Uint8Array>;

export type VaultIngestInput = {
  displayName: string;
  bytes: VaultBytes;
  /** Known size (upload, stat before import); lets R refuse early. */
  expectedSize?: number | null;
  source: VaultSource;
  sourceRef?: string | null;
  collection?: VaultCollection;
  folder?: string;
  importedBy: string;
};

export type VaultIngestOutcome =
  | {
      outcome: "ok";
      file: VaultFileRecord;
      /** true: the bytes already existed in this owner's vault and an existing object was reused (a new entry was still made). */
      deduplicated: boolean;
      /** Only for a replace: the version now current, and whether the bytes equalled it (nothing was added). */
      replaced?: { seq: number; unchanged: boolean };
    }
  | { outcome: "invalid"; reason: "name" | "folder" | "collection" }
  | {
      outcome: "quota_exceeded";
      scope: VaultQuotaScope;
      limit: number;
      used: number;
      requested: number;
    }
  | { outcome: "disk_low"; freeBytes: number; requiredBytes: number }
  | { outcome: "writer_unregistered" }
  | { outcome: "write_failed"; message: string };

/** What ingest can answer for a replace: everything an ingest can, and the target being gone or not active. */
export type VaultReplaceOutcome =
  | VaultIngestOutcome
  | { outcome: "not_found" }
  | { outcome: "not_active"; state: string };

export type VaultImportOutcome =
  | VaultIngestOutcome
  | { outcome: "refused"; reason: ImportRefusal | "changed_during_read" };

export type VaultReadOutcome =
  | {
      outcome: "ok";
      bytes: Uint8Array;
      size: number;
      mime: string;
      displayName: string;
      sensitivity: VaultSensitivity;
      contentHash: string;
      eof: boolean;
    }
  | { outcome: "not_found" }
  | { outcome: "not_readable"; state: string }
  | { outcome: "bytes_missing" };

const MAX_READ_BYTES = 4 * 1024 * 1024;
const COMMIT_ATTEMPTS = 4;

export function createVaultService(deps: VaultServiceDeps) {
  const now = deps.now ?? Date.now;
  const sleep =
    deps.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));
  const newId =
    deps.newId ??
    ((prefix: string) => {
      const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
      return `${prefix}${[...randomBytes(10)].map((byte) => alphabet[byte % 32]).join("")}`;
    });
  const warn = (message: string) => deps.logger?.warn(message);
  const extractor = createVaultExtractor({
    getStore: () => deps.getStore(),
    files: deps.files,
    config: () => deps.config().extract,
    now,
    warn,
    onProgress: (principal) => {
      deps.onChanged?.({ ownerId: principal.ownerId, fileId: "", action: "extracted" });
    },
  });

  /** Reservations whose writer is running in this process right now: recovery must leave them alone. */
  const inflight = new Set<string>();

  const lifecycle = createVaultLifecycle({
    getStore: deps.getStore,
    files: deps.files,
    incarnationId: deps.incarnationId,
    incarnationGoneEnabled: deps.incarnationGoneEnabled,
    config: deps.config,
    now,
    sleep,
    newId,
    ...(deps.workerLeaseMs !== undefined ? { workerLeaseMs: deps.workerLeaseMs } : {}),
    inflight,
    extract: (principal) => extractor.pass(principal),
    ...(deps.onChanged ? { onChanged: deps.onChanged } : {}),
    warn,
  });

  // ------------------------------------------------------------------ ingest: R, W, P, C

  async function ingest(
    principal: Principal,
    input: VaultIngestInput,
  ): Promise<VaultIngestOutcome> {
    const out = await ingestCore(principal, input);
    // Only a replace can be refused by its target, and this is not one.
    return out.outcome === "replace_refused"
      ? { outcome: "write_failed", message: "unexpected replace refusal" }
      : out;
  }

  type CoreOutcome =
    | VaultIngestOutcome
    | { outcome: "replace_refused"; reason: "not_found" | "not_active"; state?: string };

  async function ingestCore(
    principal: Principal,
    input: VaultIngestInput,
    replaceFileId?: string,
  ): Promise<CoreOutcome> {
    const cfg = deps.config();
    const displayName = normalizeVaultName(input.displayName);
    if (displayName === null) {
      return { outcome: "invalid", reason: "name" };
    }
    const folder = normalizeVaultFolder(input.folder ?? "");
    if (folder === null) {
      return { outcome: "invalid", reason: "folder" };
    }
    const collection = input.collection ?? defaultCollection(input.source);
    const expected =
      input.expectedSize === undefined || input.expectedSize === null
        ? null
        : Math.max(0, input.expectedSize);
    const free = await deps.files.freeBytes();
    const required = (expected ?? 0) + cfg.minFreeBytes;
    if (free !== undefined && free < required) {
      return { outcome: "disk_low", freeBytes: free, requiredBytes: required };
    }
    const store = await deps.getStore();
    const reserved = await store.vaultReserve({
      principal,
      now: now(),
      expectedSize: expected,
      limits: cfg.limits,
      ttlMs: cfg.reservationTtlMs,
      writerAttemptId: newId("VW"),
      incarnationId: deps.incarnationId(),
    });
    if (reserved.outcome === "writer_unregistered") {
      return { outcome: "writer_unregistered" };
    }
    if (reserved.outcome === "quota_exceeded") {
      return {
        outcome: "quota_exceeded",
        scope: reserved.scope,
        limit: reserved.limit,
        used: reserved.used,
        requested: reserved.requested,
      };
    }
    const reservation = reserved.reservation;
    inflight.add(reservation.id);
    try {
      const outcome = await runWriteProtocol(
        principal,
        input,
        cfg,
        reservation,
        { displayName, folder, collection },
        replaceFileId,
      );
      if (outcome.outcome === "ok" && cfg.extract?.enabled) {
        // Fire and forget: the caller never waits for parsing, and a failed pass is retried by the next maintenance tick.
        void kickExtract(principal);
      }
      return outcome;
    } finally {
      inflight.delete(reservation.id);
    }
  }

  const defaultCollection = (source: VaultSource): VaultCollection =>
    source === "task_output"
      ? "deliverable"
      : source === "upload" || source === "local_import"
        ? "vault"
        : "inbox";

  async function runWriteProtocol(
    principal: Principal,
    input: VaultIngestInput,
    cfg: VaultConfig,
    reservation: { id: string; newObjectId: string; stagingKey: string },
    resolved: { displayName: string; folder: string; collection: VaultCollection },
    replaceFileId?: string,
  ): Promise<CoreOutcome> {
    const store = await deps.getStore();
    const fail = async (reason: "write_failed" | "rejected"): Promise<void> => {
      await store.vaultFailReservation({
        principal,
        reservationId: reservation.id,
        now: now(),
        reason,
      });
      await deps.files.remove(vaultStagingKey(reservation.id)).catch(() => undefined);
    };

    // W: bytes to staging, hashed on the way
    let written: { hash: string; size: number; head: Uint8Array };
    try {
      written = await writeStaging(
        deps.files,
        vaultStagingKey(reservation.id),
        input.bytes,
        cfg.limits.maxFileBytes,
      );
    } catch (error) {
      await fail(error instanceof TooLargeError ? "rejected" : "write_failed");
      if (error instanceof TooLargeError) {
        return {
          outcome: "quota_exceeded",
          scope: "file",
          limit: cfg.limits.maxFileBytes,
          used: 0,
          requested: error.seen,
        };
      }
      if (error instanceof ImportChangedError) {
        return { outcome: "write_failed", message: "the source changed while it was being read" };
      }
      return {
        outcome: "write_failed",
        message: error instanceof Error ? error.message : String(error),
      };
    }
    const marked = await store.vaultMarkWritten({
      principal,
      reservationId: reservation.id,
      contentHash: written.hash,
      byteSize: written.size,
      now: now(),
      limits: cfg.limits,
    });
    if (marked.outcome === "quota_exceeded") {
      await fail("rejected");
      return {
        outcome: "quota_exceeded",
        scope: marked.scope,
        limit: marked.limit,
        used: marked.used,
        requested: marked.requested,
      };
    }
    if (marked.outcome !== "written") {
      await fail("write_failed");
      return { outcome: "write_failed", message: `reservation not writable (${marked.outcome})` };
    }

    // P: reuse the winner or rename; C re-queries the winner anyway, so P's answer is only an optimisation
    const promote = async (): Promise<boolean> => {
      const plan = await store.vaultPlanPromote({ principal, reservationId: reservation.id });
      if (plan.outcome === "reuse") {
        return true;
      }
      if (plan.outcome !== "promote") {
        return false;
      }
      try {
        await deps.files.promote(
          vaultStagingKey(plan.stagingKey),
          vaultObjectKey(plan.newObjectId),
        );
      } catch (error) {
        warn(`vault: promote failed for ${reservation.id}: ${String(error)}`);
        return false;
      }
      const done = await store.vaultMarkPromoted({
        principal,
        reservationId: reservation.id,
        now: now(),
      });
      return done.outcome === "promoted";
    };
    if (!(await promote())) {
      await fail("write_failed");
      await lifecycle.abandonReservation(principal, reservation.id, true).catch(() => undefined);
      return { outcome: "write_failed", message: "could not move the file into the vault" };
    }

    const sensitive = classifyVaultName(resolved.displayName) === "sensitive";
    const draft: VaultFileDraft = {
      displayName: resolved.displayName,
      folder: resolved.folder,
      collection: resolved.collection,
      source: input.source,
      sourceRef: input.sourceRef ?? null,
      importedBy: input.importedBy,
      ...(sensitive ? { sensitivity: "sensitive" as const, sensitivityBy: "rule" as const } : {}),
    };
    const mime = sniffVaultMime(written.head, resolved.displayName, written.size);

    // C: the only transaction that makes the file visible; may ask for P again when the winner it reused is gone
    for (let attempt = 0; attempt < COMMIT_ATTEMPTS; attempt += 1) {
      const out = await store.vaultCommit({
        principal,
        reservationId: reservation.id,
        now: now(),
        mime,
        file: draft,
        inboxRetentionMs: cfg.inboxRetentionMs,
        ...(replaceFileId !== undefined
          ? {
              replaceFileId,
              ...(cfg.keepVersions !== undefined ? { keepVersions: cfg.keepVersions } : {}),
            }
          : {}),
      });
      if (out.outcome === "need_promote") {
        if (!(await promote())) {
          break;
        }
        continue;
      }
      if (out.outcome === "committed") {
        if (!out.newObject) {
          // Our own bytes were not needed: delete them once the kernel confirms the reservation really lost.
          await lifecycle
            .deleteLoserFiles(principal, reservation.id, true)
            .catch((error: unknown) =>
              warn(`vault: loser cleanup deferred for ${reservation.id}: ${String(error)}`),
            );
        }
        const got = await store.vaultGet({ principal, fileId: out.fileId });
        if (got.outcome !== "ok") {
          return { outcome: "write_failed", message: "committed file vanished" };
        }
        deps.onChanged?.({
          ownerId: principal.ownerId,
          fileId: out.fileId,
          action: out.replaced ? "replaced" : "imported",
          collection: got.file.collection,
        });
        return {
          outcome: "ok",
          file: got.file,
          deduplicated: !out.newObject,
          ...(out.replaced ? { replaced: out.replaced } : {}),
        };
      }
      if (out.outcome === "replace_refused") {
        await lifecycle.abandonReservation(principal, reservation.id, true).catch(() => undefined);
        return out;
      }
      if (out.outcome === "invalid") {
        await lifecycle.abandonReservation(principal, reservation.id, true).catch(() => undefined);
        return { outcome: "invalid", reason: out.reason };
      }
      break; // noop / not_found: someone else settled it (an expiry); nothing is committed
    }
    await lifecycle.abandonReservation(principal, reservation.id, true).catch(() => undefined);
    return { outcome: "write_failed", message: "the reservation could not be committed" };
  }

  // ------------------------------------------------------------------ replace content / restore a version

  /**
   * New content for an existing file, kept as a new latest version (the older ones stay until more than `keepVersions` exist).
   * Name, folder, collection, sensitivity and the favorite and pin marks stay; the type is sniffed from the new bytes. The
   * bytes follow the same write protocol as an import, so a quota, a full disk or a crash behaves exactly the same way.
   */
  async function replace(
    principal: Principal,
    input: { fileId: string; bytes: VaultBytes; expectedSize?: number | null; importedBy: string },
  ): Promise<VaultReplaceOutcome> {
    const store = await deps.getStore();
    const got = await store.vaultGet({ principal, fileId: input.fileId });
    if (got.outcome !== "ok") {
      return { outcome: "not_found" };
    }
    const { file } = got;
    if (file.state !== "active") {
      return { outcome: "not_active", state: file.state };
    }
    const out = await ingestCore(
      principal,
      {
        displayName: file.displayName,
        folder: file.folder,
        collection: file.collection,
        bytes: input.bytes,
        ...(input.expectedSize !== undefined ? { expectedSize: input.expectedSize } : {}),
        source: file.source,
        importedBy: input.importedBy,
      },
      file.id,
    );
    if (out.outcome === "replace_refused") {
      return out.reason === "not_found"
        ? { outcome: "not_found" }
        : { outcome: "not_active", state: out.state ?? "unknown" };
    }
    return out;
  }

  /** Brings an older version's content back as the newest version. */
  async function restoreVersion(
    principal: Principal,
    input: { fileId: string; seq: number },
  ): Promise<VaultRestoreVersionOutcome> {
    const store = await deps.getStore();
    const cfg = deps.config();
    const out = await store.vaultRestoreVersion({
      principal,
      fileId: input.fileId,
      seq: input.seq,
      now: now(),
      ...(cfg.keepVersions !== undefined ? { keepVersions: cfg.keepVersions } : {}),
    });
    if (out.outcome === "restored") {
      deps.onChanged?.({
        ownerId: principal.ownerId,
        fileId: input.fileId,
        action: "replaced",
        collection: out.file.collection,
      });
      if (cfg.extract?.enabled) {
        void kickExtract(principal);
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ local path import

  async function importPath(
    principal: Principal,
    input: {
      path: string;
      importedBy: string;
      collection?: VaultCollection;
      folder?: string;
      displayName?: string;
    },
  ): Promise<VaultImportOutcome> {
    const cfg = deps.config();
    const opened = await openImportSource(input.path, {
      ...cfg.import,
      maxBytes: Math.min(cfg.import.maxBytes, cfg.limits.maxFileBytes),
    });
    if (!opened.ok) {
      return { outcome: "refused", reason: opened.reason };
    }
    const { source } = opened;
    try {
      return await ingest(principal, {
        displayName: input.displayName ?? source.displayName,
        bytes: source.chunks,
        expectedSize: source.size,
        source: "local_import",
        // Only the source TYPE is recorded: the full original path carries a user name and a directory structure.
        sourceRef: null,
        ...(input.collection ? { collection: input.collection } : {}),
        ...(input.folder !== undefined ? { folder: input.folder } : {}),
        importedBy: input.importedBy,
      });
    } finally {
      await source.close();
    }
  }

  // ------------------------------------------------------------------ read

  async function read(
    principal: Principal,
    input: {
      fileId: string;
      /** An older version; absent reads the current one. */
      seq?: number;
      offset?: number;
      length?: number;
      allowTrashed?: boolean;
    },
  ): Promise<VaultReadOutcome> {
    const store = await deps.getStore();
    const ref = await store.vaultReadRef({
      principal,
      fileId: input.fileId,
      ...(input.seq !== undefined ? { seq: input.seq } : {}),
      ...(input.allowTrashed ? { allowTrashed: true } : {}),
      touchAt: now(),
    });
    if (ref.outcome === "not_found") {
      return { outcome: "not_found" };
    }
    if (ref.outcome === "not_readable") {
      return { outcome: "not_readable", state: ref.state };
    }
    const key = vaultObjectKey(ref.objectId);
    if (!(await deps.files.stat(key))) {
      return { outcome: "bytes_missing" };
    }
    const offset = Math.max(0, Math.floor(input.offset ?? 0));
    const length = Math.min(
      MAX_READ_BYTES,
      Math.max(0, Math.floor(input.length ?? MAX_READ_BYTES)),
    );
    const bytes = await deps.files.readRange(key, offset, length);
    return {
      outcome: "ok",
      bytes,
      size: ref.size,
      mime: ref.mime,
      displayName: ref.displayName,
      sensitivity: ref.sensitivity,
      contentHash: ref.contentHash,
      eof: offset + bytes.byteLength >= ref.size,
    };
  }

  // Everything that can hold a reservation or a purge lease is tracked so the plugin can wait for it before it closes the
  // incarnation: a clean shutdown is only a proof that the writer is quiet if the writer really finished.
  const running = new Set<Promise<unknown>>();
  const tracked =
    <Args extends unknown[], R>(run: (...args: Args) => Promise<R>) =>
    (...args: Args): Promise<R> => {
      const promise = run(...args);
      running.add(promise);
      const forget = () => running.delete(promise);
      promise.then(forget, forget);
      return promise;
    };

  /** Resolves when no ingest / import / purge / maintenance pass is running; false when `timeoutMs` ran out first. */
  async function drain(timeoutMs = 10_000): Promise<boolean> {
    const started = Date.now();
    while (running.size > 0) {
      if (Date.now() - started > timeoutMs) {
        return false;
      }
      await Promise.race([
        Promise.allSettled(running),
        new Promise((resolve) => {
          setTimeout(resolve, 50);
        }),
      ]);
    }
    return true;
  }

  const extractTracked = tracked((principal: Principal) => extractor.pass(principal));
  const kickExtract = async (principal: Principal): Promise<void> => {
    try {
      await extractTracked(principal);
    } catch (error) {
      warn(
        `vault: extraction pass failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  return {
    ingest: tracked(ingest),
    extract: extractTracked,
    importPath: tracked(importPath),
    // Chat attachments arrive through a hook; the ingest itself is shared with the import path.
    ingestChatMedia: tracked(createChatMediaIngest({ ingest, config: deps.config })),
    ingestReplyFile: tracked(createReplyFileIngest({ ingest, config: deps.config })),
    replace: tracked(replace),
    restoreVersion: tracked(restoreVersion),
    read,
    purge: tracked(lifecycle.purge),
    maintain: tracked(lifecycle.maintain),
    drain,
  };
}

export type VaultService = ReturnType<typeof createVaultService>;
