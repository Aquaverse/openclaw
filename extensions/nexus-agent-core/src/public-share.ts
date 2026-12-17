import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { resolveStateDir } from "openclaw/plugin-sdk/state-paths";
import type { Principal } from "./store/types.js";
import type { VaultService } from "./vault/vault-service.js";

export function shareSession() {
  const dir = path.join(resolveStateDir(), "desktop-account");
  if (existsSync(path.join(dir, "sign-in-required"))) {
    return;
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
      return;
    }
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
      return;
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
export async function shareRequest(
  session: Session,
  method: "GET" | "PUT" | "POST" | "DELETE" | "PATCH",
  id?: string,
  upload?: { name: string; source: string; bytes: Uint8Array; job?: string; grant?: string },
  permission?: string,
) {
  if (id !== undefined && !/^[a-f0-9-]{36}$/.test(id)) {
    throw new Error("Invalid share ID");
  }
  const current = shareSession();
  if (
    current?.binding !== session.binding ||
    current.authorization !== session.authorization ||
    current.origin !== session.origin
  ) {
    throw new Error("Sign in again");
  }
  const response = await fetch(session.origin + "/v1/shares" + (id ? "/" + id : ""), {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: {
      authorization: session.authorization,
      ...(permission ? { "X-Share-Grant": permission } : {}),
      ...(upload
        ? {
            "Content-Type": "application/octet-stream",
            "X-Share-Name": encodeURIComponent(upload.name),
            "X-Share-Source": upload.source,
            ...(upload.job ? { "X-Share-Job": upload.job } : {}),
            ...(upload.grant ? { "X-Share-Grant": upload.grant } : {}),
          }
        : {}),
    },
    ...(upload && (method === "POST" || method === "PUT")
      ? { body: new Uint8Array(upload.bytes) }
      : {}),
  });
  if (!response.ok) {
    throw new Error("AskPepio share failed (" + response.status + ")");
  }
  if (method === "DELETE") {
    return { items: [], limit: null };
  }
  const value: unknown = await response.json();
  const rows: Item[] = Array.isArray(value) ? value : [value];
  const items = rows.map(({ id: shareId, source, name, path: route, jobId, expiresAt }) => {
    if (!/^\/share\/[a-zA-Z0-9_-]{43}$/.test(route)) {
      throw new Error("Invalid share URL");
    }
    return { id: shareId, source, name, url: session.origin + route, jobId, expiresAt };
  });
  const limit = Number(response.headers.get("X-Share-Limit"));
  return { items, limit: Number.isSafeInteger(limit) && limit > 0 ? limit : null };
}

export async function shareVaultFile(
  service: Pick<VaultService, "read">,
  principal: Principal,
  fileId: string,
  params: Record<string, unknown>,
) {
  const session = shareSession();
  if (!session) {
    return { available: false };
  }
  const source = "vault:" + fileId;
  const item = (await shareRequest(session, "GET")).items.find((entry) => entry.source === source);
  if (params.action === "status") {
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
