import type { IncomingMessage, ServerResponse } from "node:http";
import { isValidAgentId } from "@openclaw/normalization-core/agent-id";
import { readResponseWithLimit } from "../infra/http-body.js";
import { parseAskPepioPrivacyPolicy } from "../shared/askpepio-privacy.js";
import {
  browserSessionProof,
  type BrowserSession,
  type readBrowserOwner,
} from "./browser-session.js";
import { readClientRuleset } from "./client-ruleset.js";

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
  const response = await fetch(url, {
    headers: { Authorization: `Privacy ${user}:${proof}` },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  // Only an authenticated legacy account receives 204. A missing route is not legacy.
  if (response.status === 204) {
    return null;
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    return undefined;
  }
  return parseAskPepioPrivacyPolicy(
    JSON.parse((await readResponseWithLimit(response, 16 * 1024)).toString("utf8")),
  );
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
  res.setHeader("Cache-Control", "no-store");
  if (
    !active ||
    req.method !== "GET" ||
    (req.headers.origin !== undefined && req.headers.origin !== origin) ||
    (req.headers["sec-fetch-site"] !== undefined &&
      req.headers["sec-fetch-site"] !== "same-origin") ||
    ((typeof grant === "boolean" || active.accountOrigin !== undefined) &&
      active.accountOrigin !== accounts)
  ) {
    res.writeHead(403).end();
    return;
  }
  const query = URL.parse(req.url ?? "/", origin)?.searchParams;
  const agentId = query?.get("agent_id");
  if (!agentId || query?.size !== 1 || agentId !== agentId.trim() || !isValidAgentId(agentId)) {
    res.writeHead(400).end();
    return;
  }
  const proof =
    typeof grant === "boolean"
      ? active.privacyProof
      : browserSessionProof(grant.browser_refresh_token, "privacy");
  if (!proof || !/^[a-f0-9]{64}$/.test(proof) || !current()) {
    res.writeHead(403).end();
    return;
  }
  const policy = session.ruleset
    ? await readClientRuleset(accounts, active.id, proof, agentId)
    : await readWorkspacePrivacy(accounts, active.id, proof, agentId).catch(() => undefined);
  if (!current()) {
    res.writeHead(403).end();
  } else if (policy === null) {
    res.writeHead(204).end();
  } else if (policy) {
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(policy));
  } else {
    res.writeHead(503).end();
  }
}
