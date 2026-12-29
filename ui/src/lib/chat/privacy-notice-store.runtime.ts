import { parsePrivacyNotice, type PrivacyNotice } from "../../../../src/shared/privacy-notice.ts";
import { listen } from "../reactive/listener.ts";
import { requestResult, transactionComplete } from "./control-ui-database.runtime.ts";

// Separate from the disposable transcript database: sign-out retires its snapshots.
const DATABASE = "openclaw-chat-privacy";
const KEYS = "keys";
const LOGS = "logs";
const encoder = new TextEncoder();
type SealedNotice = { id: string; iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer };

async function openDatabase() {
  const request = indexedDB.open(DATABASE, 1);
  listen(
    request,
    "upgradeneeded",
    () => {
      request.result.createObjectStore(KEYS);
      request.result.createObjectStore(LOGS);
    },
    { once: true },
  );
  return requestResult(request);
}

async function read<T>(db: IDBDatabase, store: string, key: string): Promise<T | undefined> {
  const tx = db.transaction(store);
  const [value] = await Promise.all([
    requestResult<T | undefined>(tx.objectStore(store).get(key)),
    transactionComplete(tx),
  ]);
  return value;
}

async function retainKey(db: IDBDatabase, ownerId: string) {
  const existing = await read<CryptoKey>(db, KEYS, ownerId);
  if (existing) {
    return existing;
  }
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  // Concurrent first writes in two windows must use the same non-exportable key.
  const tx = db.transaction(KEYS, "readwrite");
  const keys = tx.objectStore(KEYS);
  const current = keys.get(ownerId);
  listen(
    current,
    "success",
    () => {
      if (!current.result) {
        keys.add(key, ownerId);
      }
    },
    { once: true },
  );
  await transactionComplete(tx);
  return (current.result as CryptoKey | undefined) ?? key;
}

async function identifier(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function parameters(owner: string, entry: Pick<SealedNotice, "id" | "iv">) {
  return {
    name: "AES-GCM",
    iv: entry.iv,
    additionalData: encoder.encode(JSON.stringify([owner, entry.id])),
  };
}

async function append(owner: string, run: string, notice: PrivacyNotice, limit: number) {
  const ownerId = await identifier(owner);
  const db = await openDatabase();
  try {
    const key = await retainKey(db, ownerId);
    const id = await identifier(run);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      parameters(owner, { id, iv }),
      key,
      encoder.encode(JSON.stringify([run, notice])),
    );
    // Only synchronous IndexedDB operations inside the read-modify-write transaction.
    const tx = db.transaction(LOGS, "readwrite");
    const logs = tx.objectStore(LOGS);
    const request = logs.get(ownerId);
    listen(
      request,
      "success",
      () => {
        const previous: SealedNotice[] = Array.isArray(request.result) ? request.result : [];
        const entries = previous.filter((entry) => entry?.id !== id);
        entries.push({ id, iv, ciphertext });
        logs.put(entries.slice(-limit), ownerId);
      },
      { once: true },
    );
    await transactionComplete(tx);
  } finally {
    db.close();
  }
}

// Keep arrival order even when encryption finishes out of order. A failed write
// leaves the live notice in memory and must never fall back to plaintext.
let pending = Promise.resolve();
export function savePrivacyNotice(
  owner: string,
  run: string,
  notice: PrivacyNotice,
  limit: number,
) {
  pending = pending.then(() => append(owner, run, notice, limit)).catch(() => {});
  return pending;
}

export async function loadPrivacyNotices(owner: string, limit: number) {
  await pending;
  const ownerId = await identifier(owner);
  const db = await openDatabase();
  const result = new Map<string, PrivacyNotice>();
  try {
    const key = await read<CryptoKey>(db, KEYS, ownerId);
    if (!key) {
      return result;
    }
    const entries = await read<SealedNotice[]>(db, LOGS, ownerId);
    for (const entry of entries?.slice(-limit) ?? []) {
      try {
        const bytes = await crypto.subtle.decrypt(parameters(owner, entry), key, entry.ciphertext);
        const [run, value] = JSON.parse(new TextDecoder().decode(bytes));
        const notice = parsePrivacyNotice(value);
        if (typeof run === "string" && notice) {
          result.set(run, notice);
        }
      } catch {
        // A damaged or misplaced record must not suppress the other replies.
      }
    }
  } finally {
    db.close();
  }
  return result;
}
