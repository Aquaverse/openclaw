// Recovery, reclaim, hard purge, and periodic maintenance for the personal file vault.
// Every physical delete is preceded by a store ownership check. Missing bytes count as already deleted, so each step can
// be retried after a crash without creating a second lifecycle owner.
import { DEFAULT_PURGE_RUN_LEASE_MS } from "../purge/purge-lease.js";
import type { Principal } from "../store/types.js";
import type { VaultPurgeReceipt, VaultWriterQuiet } from "../store/vault-maintenance-types.js";
import { vaultObjectKey } from "../store/vault-types.js";
import type { VaultFileStore } from "./vault-file-store.js";
import type { VaultChangeEvent, VaultConfig, VaultStore } from "./vault-service.js";

export type VaultPurgeOutcome =
  | { outcome: "purged"; receipt: VaultPurgeReceipt }
  | { outcome: "cleanup_pending"; purgeId: string; blockers: string[] }
  | { outcome: "worker_active"; purgeId: string; leaseUntil: number }
  | { outcome: "lost_lease"; purgeId: string }
  | { outcome: "invalid_state"; state: string }
  | { outcome: "not_found" };

export type VaultMaintainReport = {
  recovered: { expired: number; repaired: number; losersDeleted: number };
  reclaimed: number;
  proofsWritten: number;
  purgesResumed: number;
  inboxDiscarded: number;
  trashPurged: number;
  tombstonesRetired: number;
  reservationsPruned: number;
  receiptsCompacted: number;
  /** Files whose text was extracted during this pass. */
  extracted: number;
  checked: number;
  damaged: number;
  errors: string[];
};

type VaultLifecycleDeps = {
  getStore: () => Promise<VaultStore>;
  files: VaultFileStore;
  incarnationId: () => string;
  incarnationGoneEnabled: boolean;
  config: () => VaultConfig;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  newId: (prefix: string) => string;
  workerLeaseMs?: number;
  inflight: Set<string>;
  extract: (principal: Principal) => Promise<{ ready: number }>;
  onChanged?: (event: VaultChangeEvent) => void;
  warn: (message: string) => void;
};

const MAINTAIN_BATCH = 100;
const VERIFY_BATCH = 200;

export function createVaultLifecycle(deps: VaultLifecycleDeps) {
  const leaseMs = deps.workerLeaseMs ?? DEFAULT_PURGE_RUN_LEASE_MS;
  const verifyCursor = new Map<string, string | null>();

  /** A failed byte operation must not abort the whole pass: report "not confirmed" and let the next pass retry. */
  const confirmed = async (what: string, run: () => Promise<boolean>): Promise<boolean> => {
    try {
      return await run();
    } catch (error) {
      deps.warn(
        `vault: ${what} not confirmed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  };

  /** `writerDone`: the caller is the writer and has finished with the files while cleaning up after itself. */
  const quietFor = (reservationId: string, writerDone = false): VaultWriterQuiet => ({
    currentIncarnationId: deps.incarnationId(),
    awaited: writerDone || !deps.inflight.has(reservationId),
    incarnationGoneEnabled: deps.incarnationGoneEnabled,
  });

  /** Check, delete, record (design 5.2 recovery table). */
  async function abandonReservation(
    principal: Principal,
    reservationId: string,
    writerDone = false,
  ): Promise<boolean> {
    const store = await deps.getStore();
    const quiet = quietFor(reservationId, writerDone);
    const check = await store.vaultRecoverCheck({
      principal,
      reservationId,
      now: deps.now(),
      quiet,
    });
    if (check.outcome !== "delete" || check.kind !== "expire") {
      return false;
    }
    for (const key of [check.stagingKey, check.objectKey]) {
      if (key) {
        await deps.files.remove(key);
      }
    }
    const done = await store.vaultReservationExpire({
      principal,
      reservationId,
      now: deps.now(),
      quiet,
    });
    return done.outcome === "expired";
  }

  /** Delete the failed side of a dedup race after the kernel confirms that no object row owns it. */
  async function deleteLoserFiles(
    principal: Principal,
    reservationId: string,
    writerDone = false,
  ): Promise<boolean> {
    const store = await deps.getStore();
    const check = await store.vaultRecoverCheck({
      principal,
      reservationId,
      now: deps.now(),
      quiet: quietFor(reservationId, writerDone),
    });
    if (check.outcome !== "delete" || check.kind !== "loser_cleanup") {
      if (check.outcome === "skip" && check.reason === "object_row_exists") {
        deps.warn(
          `vault: reservation ${reservationId} lost a race but an object row owns its file; nothing deleted`,
        );
      }
      return false;
    }
    for (const key of [check.stagingKey, check.objectKey]) {
      if (key) {
        await deps.files.remove(key);
      }
    }
    return true;
  }

  /**
   * Steps after an object was claimed for reclaim: purge derived rows, delete bytes and derivatives, then settle the
   * absence proof. An unconfirmed step leaves the object reclaiming so the next pass can take over after the lease.
   */
  async function finishReclaim(
    principal: Principal,
    objectId: string,
    reclaimAttemptId: string,
    purgeRef?: { fileId: string; purgeId: string },
  ): Promise<boolean> {
    const store = await deps.getStore();
    const data = await store.vaultReclaimPurgeData({
      principal,
      objectId,
      reclaimAttemptId,
      now: deps.now(),
      leaseMs,
      ...(purgeRef ? { purgeRef } : {}),
    });
    if (data.outcome !== "ok") {
      return false;
    }
    await deps.files.remove(vaultObjectKey(objectId));
    await deps.files.removeDerived(objectId);
    if (await deps.files.stat(vaultObjectKey(objectId))) {
      return false;
    }
    const settled = await store.vaultReclaimSettle({
      principal,
      objectId,
      reclaimAttemptId,
      now: deps.now(),
    });
    return settled.outcome === "deleted";
  }

  async function proveAbsence(principal: Principal, objectId: string): Promise<boolean> {
    const store = await deps.getStore();
    await deps.files.remove(vaultObjectKey(objectId));
    await deps.files.removeDerived(objectId);
    if (await deps.files.stat(vaultObjectKey(objectId))) {
      return false;
    }
    const proof = await store.vaultAbsenceProof({
      principal,
      objectId,
      attemptId: deps.newId("VA"),
      now: deps.now(),
    });
    return proof.outcome === "proved";
  }

  async function purge(
    principal: Principal,
    fileId: string,
    requestedBy: string,
    options: { budgetMs?: number } = {},
  ): Promise<VaultPurgeOutcome> {
    const store = await deps.getStore();
    const workerAttemptId = deps.newId("VPW");
    const begin = await store.vaultPurgeBegin({
      principal,
      fileId,
      requestedBy,
      workerAttemptId,
      now: deps.now(),
      leaseMs,
    });
    if (begin.outcome === "not_found") {
      return { outcome: "not_found" };
    }
    if (begin.outcome === "invalid_state") {
      return { outcome: "invalid_state", state: begin.state };
    }
    if (begin.outcome === "worker_active") {
      return { outcome: "worker_active", purgeId: begin.purgeId, leaseUntil: begin.leaseUntil };
    }
    const purgeId = begin.purgeId;
    const ref = { principal, fileId, purgeId, workerAttemptId };
    const lease = () => ({ now: deps.now(), leaseMs });
    const deadline = deps.now() + (options.budgetMs ?? 20_000);
    const lost = async (): Promise<VaultPurgeOutcome> => ({ outcome: "lost_lease", purgeId });
    const pause = async (blockers: string[]): Promise<VaultPurgeOutcome> => {
      await store.vaultPurgeRelease(ref);
      return { outcome: "cleanup_pending", purgeId, blockers };
    };

    if (begin.phase === "sealed") {
      const recorded = await store.vaultPurgeRecordItems({ ...ref, ...lease() });
      if (recorded.outcome !== "recorded") {
        return lost();
      }
    }
    for (let round = 0; round < 400; round += 1) {
      const listed = await store.vaultPurgeItems({ ...ref, ...lease() });
      if (listed.outcome === "not_owner") {
        return lost();
      }
      if (listed.outcome === "wrong_phase") {
        const recorded = await store.vaultPurgeRecordItems({ ...ref, ...lease() });
        if (recorded.outcome !== "recorded") {
          return lost();
        }
        continue;
      }
      const pending = listed.items.filter((item) => item.state === "pending");
      if (pending.length === 0) {
        const finished = await store.vaultPurgeFinish({ ...ref, ...lease() });
        if (finished.outcome === "completed") {
          const receipts = await store.vaultPurgeReceipts({ principal, purgeId });
          const receipt = receipts.receipts[0];
          deps.onChanged?.({ ownerId: principal.ownerId, fileId, action: "purged" });
          if (!receipt) {
            return pause(["receipt_unreadable"]);
          }
          return { outcome: "purged", receipt };
        }
        if (finished.outcome === "not_owner") {
          return lost();
        }
        if (finished.outcome === "cleanup_pending") {
          return pause([`cleanup_pending:${finished.count}`]);
        }
        if (finished.outcome === "not_ready" && finished.reason === "goal_links") {
          return pause(["goal_links_remain"]);
        }
        if (finished.outcome === "not_ready" && finished.reason !== "reevaluate") {
          return pause([`not_ready:${finished.reason}`]);
        }
        continue;
      }
      let progressed = false;
      const blockers = new Set<string>();
      for (const item of pending) {
        const result = await store.vaultPurgeEvaluateItem({
          ...ref,
          ...lease(),
          objectId: item.objectId,
          reclaimAttemptId: deps.newId("VRC"),
        });
        if (result.outcome === "not_owner") {
          return lost();
        }
        if (result.outcome === "reclaim_claimed") {
          const done = await confirmed("reclaim", () =>
            finishReclaim(principal, item.objectId, result.reclaimAttemptId, { fileId, purgeId }),
          );
          progressed = progressed || done;
          if (!done) {
            blockers.add("reclaim_unconfirmed");
          }
        } else if (result.outcome === "needs_proof") {
          const proved = await confirmed("absence proof", () =>
            proveAbsence(principal, item.objectId),
          );
          progressed = progressed || proved;
          if (!proved) {
            blockers.add("absence_unconfirmed");
          }
        } else if (result.outcome === "waiting") {
          blockers.add("reclaim_in_progress_elsewhere");
        } else {
          progressed = true;
        }
      }
      if (!progressed) {
        if (deps.now() >= deadline) {
          return pause([...blockers]);
        }
        await deps.sleep(250);
      } else if (deps.now() >= deadline) {
        return pause(["budget_exhausted"]);
      }
    }
    return pause(["round_limit"]);
  }

  async function maintain(principal: Principal): Promise<VaultMaintainReport> {
    const cfg = deps.config();
    const store = await deps.getStore();
    const report: VaultMaintainReport = {
      recovered: { expired: 0, repaired: 0, losersDeleted: 0 },
      reclaimed: 0,
      proofsWritten: 0,
      purgesResumed: 0,
      inboxDiscarded: 0,
      trashPurged: 0,
      tombstonesRetired: 0,
      reservationsPruned: 0,
      receiptsCompacted: 0,
      extracted: 0,
      checked: 0,
      damaged: 0,
      errors: [],
    };
    const step = async (name: string, run: () => Promise<void>): Promise<void> => {
      try {
        await run();
      } catch (error) {
        report.errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    };

    await step("recovery", async () => {
      const items = await store.vaultListRecoverable({
        principal,
        now: deps.now(),
        limit: MAINTAIN_BATCH,
      });
      for (const item of items) {
        if (deps.inflight.has(item.reservationId)) {
          continue;
        }
        try {
          if (item.kind === "repair_promoted") {
            const out = await store.vaultRepairPromoted({
              principal,
              reservationId: item.reservationId,
              now: deps.now(),
            });
            if (out.outcome === "committed") {
              report.recovered.repaired += 1;
            } else if (out.outcome === "failed") {
              deps.warn(
                `vault: promoted reservation ${item.reservationId} did not match its object (${out.reason})`,
              );
            }
          } else if (item.kind === "expire") {
            if (await abandonReservation(principal, item.reservationId)) {
              report.recovered.expired += 1;
            }
          } else if (await deleteLoserFiles(principal, item.reservationId)) {
            report.recovered.losersDeleted += 1;
          }
        } catch (error) {
          report.errors.push(
            `recovery ${item.reservationId}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    });

    await step("reclaim", async () => {
      const candidates = await store.vaultReclaimCandidates({
        principal,
        now: deps.now(),
        graceMs: cfg.reclaimGraceMs,
        limit: MAINTAIN_BATCH,
      });
      for (const candidate of candidates) {
        if (candidate.needsProof) {
          if (await confirmed("absence proof", () => proveAbsence(principal, candidate.objectId))) {
            report.proofsWritten += 1;
          }
          continue;
        }
        const attempt = deps.newId("VRC");
        const claim = await store.vaultReclaimClaim({
          principal,
          objectId: candidate.objectId,
          reclaimAttemptId: attempt,
          now: deps.now(),
          leaseMs,
          graceMs: cfg.reclaimGraceMs,
        });
        if (
          claim.outcome === "claimed" &&
          (await confirmed("reclaim", () => finishReclaim(principal, candidate.objectId, attempt)))
        ) {
          report.reclaimed += 1;
        }
      }
    });

    await step("purge-resume", async () => {
      const runs = await store.vaultPurgeListRuns({
        principal,
        now: deps.now(),
        limit: MAINTAIN_BATCH,
      });
      for (const run of runs.runs) {
        const out = await purge(principal, run.fileId, "system:maintenance");
        if (out.outcome === "purged") {
          report.purgesResumed += 1;
        }
      }
    });

    await step("due", async () => {
      const due = await store.vaultListDue({
        principal,
        now: deps.now(),
        trashRetentionMs: cfg.trashRetentionMs,
        limit: MAINTAIN_BATCH,
      });
      for (const fileId of due.expiredInbox) {
        const out = await store.vaultDiscard({ principal, fileId, now: deps.now() });
        if (out.outcome === "ok") {
          report.inboxDiscarded += 1;
          deps.onChanged?.({
            ownerId: principal.ownerId,
            fileId,
            action: "discarded",
            collection: "inbox",
          });
        }
      }
      for (const fileId of due.trashedDue) {
        const out = await purge(principal, fileId, "system:trash-retention");
        if (out.outcome === "purged") {
          report.trashPurged += 1;
        }
      }
    });

    await step("housekeeping", async () => {
      report.tombstonesRetired = (
        await store.vaultRetireTombstones({
          principal,
          now: deps.now(),
          retentionMs: cfg.tombstoneRetentionMs,
          limit: MAINTAIN_BATCH,
        })
      ).retired;
      report.reservationsPruned = (
        await store.vaultPruneReservations({
          principal,
          now: deps.now(),
          retentionMs: cfg.reservationRetentionMs,
          limit: MAINTAIN_BATCH,
        })
      ).pruned;
      report.receiptsCompacted = (
        await store.vaultCompactReceipts({
          principal,
          now: deps.now(),
          retentionMs: cfg.receiptHashRetentionMs,
        })
      ).compacted;
    });

    await step("extract", async () => {
      report.extracted = (await deps.extract(principal)).ready;
    });

    await step("integrity", async () => {
      const batch = await store.vaultVerifyBatch({
        principal,
        afterFileId: verifyCursor.get(principal.ownerId) ?? null,
        limit: VERIFY_BATCH,
      });
      verifyCursor.set(principal.ownerId, batch.nextCursor);
      for (const item of batch.items) {
        report.checked += 1;
        const found = await deps.files.stat(vaultObjectKey(item.objectId));
        if (found && found.size === item.size) {
          continue;
        }
        const marked = await store.vaultMarkDamaged({
          principal,
          fileId: item.fileId,
          now: deps.now(),
        });
        if (marked.outcome === "marked") {
          report.damaged += 1;
          deps.warn(
            `vault: file ${item.fileId} points at ${found ? "an object of the wrong size" : "a missing object"}`,
          );
          deps.onChanged?.({ ownerId: principal.ownerId, fileId: item.fileId, action: "damaged" });
        }
      }
    });
    return report;
  }

  return { abandonReservation, deleteLoserFiles, purge, maintain };
}
