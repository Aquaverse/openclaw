import { formatZonedTimestamp } from "../../infra/format-time/format-datetime.js";
import { isRecord } from "../../utils.js";
import { resolveUserTimezone } from "../date-time.js";
import {
  jsonResult,
  readNonNegativeIntegerParam,
  readPositiveIntegerParam,
  readToolStringParam,
} from "./common.js";
import type { createCronToolGatewayCaller } from "./cron-tool-gateway.js";
import { CRON_TOOL_LIST_MAX_LIMIT } from "./cron-tool-schema.js";
import type { GatewayCallOptions } from "./gateway.js";

export function requireCronJobIdParam(params: Record<string, unknown>): string {
  const id = readToolStringParam(params, "jobId") ?? readToolStringParam(params, "id");
  if (!id) {
    throw new Error(
      "jobId required (id accepted for backward compatibility). Use list with includeDisabled:true and pass the exact job ID, not a run ID or name.",
    );
  }
  return id;
}

export async function readCronRunHistory(
  params: Record<string, unknown>,
  callGateway: ReturnType<typeof createCronToolGatewayCaller>,
  gatewayOpts: GatewayCallOptions,
  configuredZone?: string,
) {
  const id = requireCronJobIdParam(params);
  const runId = readToolStringParam(params, "runId");
  const result = await callGateway("cron.runs", gatewayOpts, {
    id,
    ...(runId ? { runId } : {}),
    limit: readPositiveIntegerParam(params, "limit", { max: CRON_TOOL_LIST_MAX_LIMIT }),
    offset: readNonNegativeIntegerParam(params, "offset"),
  });
  if (!isRecord(result) || !Array.isArray(result.entries)) {
    return jsonResult(result);
  }
  const timeZone = resolveUserTimezone(configuredZone);
  const local = (ms: unknown) =>
    typeof ms === "number"
      ? formatZonedTimestamp(new Date(ms), { timeZone, displaySeconds: true })
      : undefined;
  const entries = result.entries.map((entry: unknown) =>
    isRecord(entry)
      ? Object.assign({}, entry, {
          startedLocal: local(entry.runAtMs),
          finishedLocal: local(entry.ts),
          nextRunLocal: local(entry.nextRunAtMs),
        })
      : entry,
  );
  return jsonResult({ ...result, timeZone, entries });
}
