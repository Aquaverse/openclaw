import { captureSessionMcpRuntimeRetirement } from "../agents/agent-bundle-mcp-manager-api.js";
import * as embeddedRuns from "../agents/embedded-agent-runner/runs.js";
import type { CronServiceDeps } from "../cron/service/state.js";
import type { GatewayScheduler } from "../infra/gateway-scheduler.js";
import type { getChildLogger } from "../logging.js";

export function createCronAgentTimeoutHandlers(
  scheduler: GatewayScheduler,
  cronLogger: Pick<ReturnType<typeof getChildLogger>, "warn">,
): Pick<CronServiceDeps, "cleanupTimedOutAgentRun" | "onIsolatedAgentSetupTimeout"> {
  return {
    cleanupTimedOutAgentRun: async ({ job, execution }) => {
      if (!execution?.sessionId) {
        return;
      }
      const mcpRetirement = captureSessionMcpRuntimeRetirement({
        sessionId: execution.sessionId,
        sessionKey: execution.sessionKey,
      });
      const cleanup = {
        sessionId: execution.sessionId,
        sessionKey: execution.sessionKey,
        settleMs: 15_000,
        forceClear: true,
        reason: "cron_timeout",
      };
      const result = await (execution.runId
        ? embeddedRuns.abortAndDrainEmbeddedAgentRunByRunId({ ...cleanup, runId: execution.runId })
        : embeddedRuns.abortAndDrainEmbeddedAgentRun(cleanup));
      if (!result) {
        cronLogger.warn(
          { jobId: job.id, sessionId: execution.sessionId, sessionKey: execution.sessionKey },
          "cron: timed-out agent run no longer registered; kept the current run",
        );
        return;
      }
      cronLogger.warn(
        {
          jobId: job.id,
          sessionId: execution.sessionId,
          sessionKey: execution.sessionKey,
          aborted: result.aborted,
          drained: result.drained,
          forceCleared: result.forceCleared,
        },
        "cron: cleaned up timed-out agent run",
      );
      await mcpRetirement
        ?.retire(() => scheduler.signal.throwIfAborted())
        .catch((error: unknown) => {
          cronLogger.warn(
            { jobId: job.id, sessionId: execution.sessionId },
            `cron: failed to retire MCP runtime for timed-out session: ${String(error)}`,
          );
        });
    },
    onIsolatedAgentSetupTimeout: ({ job, error, timeoutMs }) => {
      cronLogger.warn(
        {
          jobId: job.id,
          jobName: job.name,
          timeoutMs,
          error,
        },
        "cron: isolated agent setup timed out before runner start; backing off job without gateway restart",
      );
    },
  };
}
