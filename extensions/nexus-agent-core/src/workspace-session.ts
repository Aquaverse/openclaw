import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { resolveStateDir } from "openclaw/plugin-sdk/state-paths";

// DesktopAccount and the development login append independent, purpose-bound proofs.
export function workspaceSession(purpose: "Share" | "Directory") {
  const dir = path.join(resolveStateDir(), "desktop-account");
  if (existsSync(path.join(dir, "sign-in-required"))) {
    return undefined;
  }
  try {
    const fields = readFileSync(path.join(dir, "browser-owner"), "utf8").split("\n");
    const [id, secret, , origin] = fields;
    const proof = fields[purpose === "Share" ? 4 : 7];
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
    return { origin: url.origin, binding: secret, authorization: `${purpose} ${id}:${proof}` };
  } catch {
    // An unbound or signed-out workspace has no account access.
    return undefined;
  }
}
