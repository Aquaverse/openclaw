// W of the vault write protocol: bytes to `staging/<reservation>`, hashed on the way (Vault design 5.2).
//
// Extracted from the service so the protocol's "where do the bytes come from" question lives in one place. Every source is
// copied into a vault-owned inode: sharing an inode with the media store makes the host's safe replay reader reject it.
import { createHash } from "node:crypto";
import type { VaultFileStore } from "./vault-file-store.js";
import type { VaultBytes } from "./vault-service.js";

export const HEAD_BYTES = 4096;

/** The file is bigger than the per-file limit; `seen` is what was counted before giving up. */
export class TooLargeError extends Error {
  constructor(readonly seen: number) {
    super("file is larger than the single-file limit");
  }
}

const isAsyncIterable = (value: unknown): value is AsyncIterable<Uint8Array> =>
  typeof value === "object" && value !== null && Symbol.asyncIterator in value;

async function* chunksOf(bytes: VaultBytes): AsyncGenerator<Uint8Array> {
  if (bytes instanceof Uint8Array) {
    yield bytes;
  } else if (isAsyncIterable(bytes)) {
    for await (const chunk of bytes) {
      yield chunk;
    }
  } else {
    for (const chunk of bytes) {
      yield chunk;
    }
  }
}

/**
 * Fill `stagingKey` with the bytes, returning the content hash, the size and the first `HEAD_BYTES` (for mime sniffing).
 *
 * The bytes are always copied into vault-owned staging before promotion.
 */
export async function writeStaging(
  files: VaultFileStore,
  stagingKey: string,
  bytes: VaultBytes,
  maxBytes: number,
): Promise<{ hash: string; size: number; head: Uint8Array }> {
  const writer = await files.createStaging(stagingKey);
  const digest = createHash("sha256");
  const head = Buffer.alloc(HEAD_BYTES);
  let headLength = 0;
  let size = 0;
  try {
    for await (const chunk of chunksOf(bytes)) {
      size += chunk.byteLength;
      if (size > maxBytes) {
        throw new TooLargeError(size);
      }
      if (headLength < HEAD_BYTES) {
        const take = Math.min(HEAD_BYTES - headLength, chunk.byteLength);
        head.set(chunk.subarray(0, take), headLength);
        headLength += take;
      }
      digest.update(chunk);
      await writer.write(chunk);
    }
    await writer.finish();
  } catch (error) {
    await writer.abort();
    throw error;
  }
  return { hash: digest.digest("hex"), size, head: new Uint8Array(head.subarray(0, headLength)) };
}
