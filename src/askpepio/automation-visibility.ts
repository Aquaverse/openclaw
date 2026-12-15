import { listAgentIds } from "../agents/agent-scope-config.js";
import { readDefaultProactiveJobReceiptsByKeyAsync } from "../cron/proactive-job-receipt.js";
import { cronStoreKey } from "../cron/store/key.js";
import type { GatewayRequestContext } from "../gateway/server-methods/types.js";

export async function readSetupAutomationIds(context: GatewayRequestContext) {
  const agentIds = listAgentIds(context.getRuntimeConfig());
  const receipts = await readDefaultProactiveJobReceiptsByKeyAsync(
    context.cron.getStoreKey?.() ?? cronStoreKey(context.cronStorePath),
    agentIds,
  );
  return new Set(Object.values(receipts).map((receipt) => receipt.jobId));
}
