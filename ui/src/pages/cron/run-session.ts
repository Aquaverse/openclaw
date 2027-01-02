import {
  parseAgentSessionKey,
  parseCronRunScopeSuffix,
} from "../../../../src/sessions/session-key-utils.js";
import type { CronRunLogEntry, GatewaySessionRow } from "../../api/types.ts";
import type { ApplicationContext } from "../../app/context.ts";
import { gatewayPresentationScope } from "../../app/gateway-presentation-scope.ts";
import { canCallGatewayMethod } from "../../lib/gateway-methods.ts";
import { sessionNavigationTarget } from "../../lib/sessions/route-navigation.ts";

// A dashboard schedule records its existing conversation. Never infer it from the
// current job or open a reusable cron base key that could point to another retry.
export async function resolveRunSession(context: ApplicationContext, entry: CronRunLogEntry) {
  const { sessionKey, sessionId, jobId } = entry;
  const agentId = parseAgentSessionKey(sessionKey)?.agentId;
  const { baseSessionKey, runId } = parseCronRunScopeSuffix(sessionKey);
  const dashboard =
    agentId &&
    sessionKey?.startsWith(`agent:${agentId}:dashboard:`) &&
    /^[^:\s]+$/u.test(sessionKey.slice(`agent:${agentId}:dashboard:`.length));
  if (
    !agentId ||
    !sessionKey ||
    !sessionId ||
    (!dashboard && (runId !== sessionId || !baseSessionKey?.endsWith(`:cron:${jobId}`)))
  ) {
    return;
  }
  const { gateway } = context;
  const snapshot = gateway.snapshot;
  if (!snapshot.client || !canCallGatewayMethod(snapshot, "sessions.describe", "operator.read")) {
    return;
  }
  const scope = gatewayPresentationScope(gateway).key;
  const current = () =>
    gateway.snapshot.phase === "connected" &&
    gateway.snapshot.client === snapshot.client &&
    gatewayPresentationScope(gateway).key === scope;
  const result = await snapshot.client
    .request<{ session: GatewaySessionRow | null }>("sessions.describe", { key: sessionKey })
    .catch(() => null);
  const row = result?.session;
  if (!current() || row?.key !== sessionKey || row.sessionId !== sessionId || row.archived) {
    return;
  }
  return () => {
    if (current()) {
      const target = sessionNavigationTarget({
        row,
        basePath: context.basePath,
        fallbackAgentId: agentId,
        face: "chat",
        sessionKey,
        exactKey: true,
      });
      context.navigate("chat", target.options);
    }
  };
}
