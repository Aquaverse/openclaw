import { isValidAgentId } from "@openclaw/normalization-core/agent-id";
import { sha256Hex } from "@openclaw/normalization-core/node-crypto";
import { readResponseWithLimit } from "../infra/http-body.js";
import { parseClientRuleset, type ClientRuleset } from "../shared/askpepio-client-rules.js";

type Result = ClientRuleset | null | undefined;
const cache = new Map<string, { until: number; request: Promise<Result> }>();

async function download(url: URL, user: string, proof: string): Promise<Result> {
  const response = await fetch(url, {
    headers: { Authorization: `Privacy ${user}:${proof}` },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (response.status === 204) {
    return null;
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    return undefined;
  }
  return parseClientRuleset(
    JSON.parse((await readResponseWithLimit(response, 256 * 1024)).toString("utf8")),
  );
}

export async function readClientRuleset(
  accounts: string,
  user: string,
  proof: string,
  agentId: string,
): Promise<Result> {
  if (!isValidAgentId(agentId) || !/^[a-f0-9]{64}$/.test(proof) || !URL.canParse(accounts)) {
    return undefined;
  }
  const origin = new URL(accounts);
  if (origin.protocol !== "https:" || origin.username || origin.password) {
    return undefined;
  }
  const url = new URL("/v1/gateway/privacy/ruleset", origin);
  url.searchParams.set("agent_id", agentId);
  // The login grant changes on workspace rotation, including a new login to the same mailbox.
  const key = sha256Hex(JSON.stringify([url.href, user, proof]));
  const now = Date.now();
  const existing = cache.get(key);
  if (existing && existing.until > now) {
    return existing.request;
  }
  for (const [id, item] of cache) {
    if (item.until <= now || cache.size >= 32) {
      cache.delete(id);
    }
  }
  const request = download(url, user, proof).catch(() => undefined);
  cache.set(key, { request, until: now + 60_000 });
  const result = await request;
  if (result === undefined && cache.get(key)?.request === request) {
    cache.delete(key);
  }
  return result;
}
