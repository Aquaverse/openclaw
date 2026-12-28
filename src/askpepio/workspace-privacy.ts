import type { IncomingMessage, ServerResponse } from "node:http";
import { isValidAgentId } from "@openclaw/normalization-core/agent-id";
import { parseAskPepioPrivacyPolicy } from "../shared/askpepio-privacy.js";
import {
  browserSessionProof,
  type BrowserSession,
  type readBrowserOwner,
} from "./browser-session.js";
import { readClientRuleset } from "./client-ruleset.js";
import { downloadPrivacy } from "./privacy-request.js";

async function readWorkspacePrivacy(
  accounts: string,
  user: string,
  proof: string,
  agentId: string,
) {
  const url = new URL("/v1/gateway/privacy", accounts);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Invalid account service");
  }
  url.searchParams.set("agent_id", agentId);
  return downloadPrivacy("summary", url, user, proof, parseAskPepioPrivacyPolicy);
}

export async function serveWorkspacePrivacy(
  req: IncomingMessage,
  res: ServerResponse,
  session: {
    ruleset: boolean;
    accounts: string;
    origin: string;
    active: ReturnType<typeof readBrowserOwner> | undefined;
    grant: BrowserSession | boolean;
    current: () => boolean;
  },
) {
  const { accounts, origin, active, grant, current } = session;
  const operation = session.ruleset ? "ruleset" : "summary";
  const reject = (reason: string, status = 403) => {
    console.warn(`[AskPepio] privacy operation=${operation} status=${status} reason=${reason}`);
    res.writeHead(status).end();
  };
  res.setHeader("Cache-Control", "no-store");
  if (
    !active ||
    req.method !== "GET" ||
    (req.headers.origin !== undefined && req.headers.origin !== origin) ||
    (req.headers["sec-fetch-site"] !== undefined && req.headers["sec-fetch-site"] !== "same-origin")
  ) {
    if (!active) {
      res.setHeader("X-AskPepio-Login", "required");
    }
    reject(!active ? "unauthenticated" : "origin-or-method");
    return;
  }
  if (
    (typeof grant === "boolean" || active.accountOrigin !== undefined) &&
    active.accountOrigin !== accounts
  ) {
    reject(active.accountOrigin ? "account-origin-mismatch" : "missing-account-binding");
    return;
  }
  const query = URL.parse(req.url ?? "/", origin)?.searchParams;
  const agentId = query?.get("agent_id");
  if (!agentId || query?.size !== 1 || agentId !== agentId.trim() || !isValidAgentId(agentId)) {
    reject("invalid-agent", 400);
    return;
  }
  const proof =
    typeof grant === "boolean"
      ? active.privacyProof
      : browserSessionProof(grant.browser_refresh_token, "privacy");
  if (!proof || !/^[a-f0-9]{64}$/.test(proof) || !current()) {
    reject(!proof ? "missing-proof" : "invalid-or-rotated-proof");
    return;
  }
  const policy = session.ruleset
    ? await readClientRuleset(accounts, active.id, proof, agentId)
    : await readWorkspacePrivacy(accounts, active.id, proof, agentId).catch(() => undefined);
  if (!current()) {
    reject("workspace-changed");
  } else if (policy === null) {
    res.writeHead(204).end();
  } else if (policy) {
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(policy));
  } else {
    res.writeHead(503).end();
  }
}
