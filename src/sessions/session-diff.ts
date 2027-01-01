import fs from "node:fs/promises";
import path from "node:path";
import type { SessionsDiffResult } from "../../packages/gateway-protocol/src/index.js";
import type { SessionDiffBaseline } from "../config/sessions/types.js";
import type { DiffReadTiming } from "../infra/diff-read-timing.js";
import { hasErrnoCode } from "../infra/errno.js";
import { runGitReadOperation } from "../infra/git-read-cache.js";
import type { GitCheckoutDiffInput } from "../infra/git-read-operations.js";

export async function loadCheckoutDiff(
  params: GitCheckoutDiffInput & { sessionKey: string; poll?: boolean },
  diffTiming?: DiffReadTiming,
): Promise<SessionsDiffResult> {
  const { sessionKey, poll, ...input } = params;
  const diff = await runGitReadOperation({ type: "checkout.diff", input }, { diffTiming, poll });
  return { ...diff, sessionKey };
}

// Avoid booting the content worker for plain desktop workspaces. Resolve aliases
// first and never cache absence: a later session may follow a git init.
async function definitelyOutsideCheckout(cwd: string) {
  if (!path.isAbsolute(cwd) || process.env.GIT_DIR || process.env.GIT_WORK_TREE) {
    return false;
  }
  try {
    let dir = await fs.realpath(cwd);
    for (;;) {
      // A linked checkout uses a .git file. Bare repositories have HEAD at root.
      for (const marker of [".git", "HEAD"]) {
        try {
          await fs.lstat(path.join(dir, marker));
          return false;
        } catch (error) {
          if (!hasErrnoCode(error, "ENOENT")) {
            return false;
          }
        }
      }
      const parent = path.dirname(dir);
      if (parent === dir) {
        return true;
      }
      dir = parent;
    }
  } catch {
    return false;
  }
}

export async function captureSessionDiffBaseline(params: {
  cwd: string;
  sessionId: string;
}): Promise<SessionDiffBaseline | undefined> {
  if (await definitelyOutsideCheckout(params.cwd)) {
    return undefined;
  }
  const baseline = await runGitReadOperation({
    type: "checkout.baseline",
    input: { cwd: params.cwd },
  });
  return baseline ? { ...baseline, sessionId: params.sessionId } : undefined;
}
