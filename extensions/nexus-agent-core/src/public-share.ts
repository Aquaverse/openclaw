import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { resolveStateDir } from "openclaw/plugin-sdk/state-paths";
import { sha256Hex } from "./canonical.js";
import type { Principal } from "./store/types.js";
import type { VaultFileRecord } from "./store/vault-types.js";
import type { VaultService } from "./vault/vault-service.js";

export type ShareVault = {
  service: Pick<VaultService, "read">;
  principal: Principal;
  getFile: (
    fileId: string,
  ) => Promise<
    | Pick<
        VaultFileRecord,
        | "displayName"
        | "updatedAt"
        | "state"
        | "sensitivity"
        | "contentHash"
        | "sourceRef"
        | "source"
      >
    | undefined
  >;
};
export const chatSharePrefix = (sessionKey: string) => "chat:" + sha256Hex(sessionKey) + ":";

export function shareSession() {
  const dir = path.join(resolveStateDir(), "desktop-account");
  if (existsSync(path.join(dir, "sign-in-required"))) {
    return undefined;
  }
  try {
    const [id, secret, , origin, proof] = readFileSync(
      path.join(dir, "browser-owner"),
      "utf8",
    ).split("\n");
    if (
      !id ||
      !secret ||
      !origin ||
      !proof ||
      !/^[a-f0-9-]{36}$/.test(id) ||
      !/^[a-f0-9]{64}$/.test(proof) ||
      !/^[a-f0-9]{64}$/.test(secret)
    ) {
      return undefined;
    }
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
      return undefined;
    }
    return { origin: url.origin, binding: secret, authorization: `Share ${id}:${proof}` };
  } catch {
    // An unbound or signed-out workspace cannot publish.
    return undefined;
  }
}

type Item = {
  id: string;
  source: string;
  name: string;
  path: string;
  jobId: string | null;
  expiresAt: string | null;
};
export type Session = NonNullable<ReturnType<typeof shareSession>>;
export class ShareSignInRequired extends Error {
  constructor() {
    super("Sign in to manage shares");
  }
}

export async function shareRequest(
  session: Session,
  method: "GET" | "PUT" | "POST" | "DELETE" | "PATCH",
  id?: string,
  upload?: {
    name: string;
    source: string;
    bytes: Uint8Array;
    job?: string;
    grant?: string;
    requireNew?: boolean;
    snapshotAgent?: string;
  },
  permission?: string,
): Promise<{
  items: Array<Omit<Item, "path"> & { url: string }>;
  limit: number | null;
  conversationViewer?: boolean;
  snapshotPolicyVersion?: string | null;
}> {
  if (id !== undefined && !/^[a-f0-9-]{36}$/.test(id)) {
    throw new Error("Invalid share ID");
  }
  const current = shareSession();
  if (
    current?.binding !== session.binding ||
    current.authorization !== session.authorization ||
    current.origin !== session.origin
  ) {
    throw new ShareSignInRequired();
  }
  const send = (authorization: string) =>
    fetch(session.origin + "/v1/shares" + (id ? "/" + id : ""), {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        authorization,
        ...(permission ? { "X-Share-Grant": permission } : {}),
        ...(upload
          ? {
              "Content-Type": "application/octet-stream",
              "X-Share-Name": encodeURIComponent(upload.name),
              "X-Share-Source": upload.source,
              ...(upload.snapshotAgent ? { "X-Share-Agent": upload.snapshotAgent } : {}),
              ...(upload.job ? { "X-Share-Job": upload.job } : {}),
              ...(upload.grant ? { "X-Share-Grant": upload.grant } : {}),
            }
          : {}),
      },
      ...(upload && (method === "POST" || method === "PUT")
        ? { body: new Uint8Array(upload.bytes) }
        : {}),
    });
  const checkOwner = () => {
    const active = shareSession();
    if (
      !active ||
      active.binding !== session.binding ||
      active.origin !== session.origin ||
      active.authorization.split(":")[0] !== session.authorization.split(":")[0]
    ) {
      throw new ShareSignInRequired();
    }
    return active;
  };
  let response = await send(session.authorization);
  if (response.status === 401 && method === "GET") {
    const active = checkOwner();
    // Only retry a read when a concurrent native refresh actually replaced this proof.
    if (active.authorization !== session.authorization) {
      response = await send(active.authorization);
    }
  }
  if (response.status === 401) {
    throw new ShareSignInRequired();
  }
  if (!response.ok) {
    // Another publisher can win between list and create, including at the quota boundary.
    if (
      method === "POST" &&
      upload &&
      !upload.requireNew &&
      (response.status === 409 || response.status === 413)
    ) {
      const listing = await shareRequest(session, "GET");
      const existing = listing.items.find((row) => row.source === upload.source);
      if (existing) {
        return { items: [existing], limit: listing.limit };
      }
    }
    throw new Error("AskPepio share failed (" + response.status + ")");
  }
  if (method === "DELETE") {
    return { items: [], limit: null };
  }
  const value: unknown = await response.json();
  checkOwner();
  const rows: Item[] = Array.isArray(value) ? value : [value];
  const items = rows.map(({ id: shareId, source, name, path: route, jobId, expiresAt }) => {
    if (!/^\/share\/[a-zA-Z0-9_-]{43}$/.test(route)) {
      throw new Error("Invalid share URL");
    }
    return { id: shareId, source, name, url: session.origin + route, jobId, expiresAt };
  });
  const limit = Number(response.headers.get("X-Share-Limit"));
  return {
    items,
    limit: Number.isSafeInteger(limit) && limit > 0 ? limit : null,
    snapshotPolicyVersion: response.headers.get("X-Share-Snapshot-Policy"),
    conversationViewer: response.headers.get("X-Share-Conversation") === "1",
  };
}

export async function shareVaultFile(
  service: Pick<VaultService, "read">,
  principal: Principal,
  fileId: string,
  params: Record<string, unknown>,
  session = shareSession(),
) {
  if (!session) {
    return { available: false };
  }
  const source = "vault:" + fileId;
  const item = (await shareRequest(session, "GET")).items.find((entry) => entry.source === source);
  if (
    params.action === "status" ||
    (params.action === "publish" && params.shareId === null && item)
  ) {
    return { available: true, item };
  }
  if (params.shareId !== (item?.id ?? null)) {
    throw new Error("Share changed. Reopen the share dialog.");
  }
  if (params.action === "revoke" && item) {
    await shareRequest(session, "DELETE", item.id);
    return { available: true };
  }
  if (params.action !== "publish") {
    throw new Error("Invalid share action");
  }
  const chunks: Uint8Array[] = [];
  let offset = 0;
  for (;;) {
    const out = await service.read(principal, { fileId, offset, length: 1024 * 1024 });
    if (
      out.outcome !== "ok" ||
      out.sensitivity !== "normal" ||
      out.size > 20 * 1024 * 1024 ||
      out.contentHash !== params.contentHash ||
      out.displayName !== params.name ||
      !out.bytes.length
    ) {
      throw new Error("File unavailable, sensitive, too large or changed");
    }
    chunks.push(out.bytes);
    offset += out.bytes.length;
    if (!out.eof) {
      continue;
    }
    const bytes = Buffer.concat(chunks);
    if (
      offset !== out.size ||
      createHash("sha256").update(bytes).digest("hex") !== out.contentHash
    ) {
      throw new Error("File changed");
    }
    const {
      items: [saved],
    } = await shareRequest(session, item ? "PUT" : "POST", item?.id, {
      name: out.displayName,
      source,
      bytes,
    });
    return { available: true, item: saved };
  }
}

export async function sessionShares(session: Session, sessionKey: string, vault?: ShareVault) {
  const { items } = await shareRequest(session, "GET");
  const prefix = chatSharePrefix(sessionKey);
  const matches = await Promise.all(
    items.map(async (item) => {
      if (item.source.startsWith(prefix)) {
        return true;
      }
      if (!vault || !item.source.startsWith("vault:")) {
        return false;
      }
      const file = await vault.getFile(item.source.slice(6));
      return (
        file?.sensitivity === "normal" &&
        (file.source === "chat" || file.source === "task_output") &&
        file.sourceRef?.startsWith(sessionKey + "#")
      );
    }),
  );
  return { items: items.filter((_, index) => matches[index]) };
}
