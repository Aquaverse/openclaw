import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { getPluginToolMeta } from "../plugins/tool-metadata.js";
import {
  gateAgentToolExecution,
  markAgentToolExecutionUnavailable,
} from "./agent-tool-availability.js";
import { copyAgentToolMetadata } from "./agent-tool-metadata.js";
import { guardOwnerTool } from "./scheduled-owner-tool-guard.js";
import { isMutatingToolCall } from "./tool-mutation.js";
import { CRON_SCOPED_READ_ACTIONS, isAutomationsToolName } from "./tools/automations-tool-name.js";
import { readToolStringParam, type AnyAgentTool } from "./tools/common.js";
import { prepareCronToolArguments } from "./tools/cron-tool-canonicalize.js";

/**
 * A host system turn: a session event the Gateway started (a scheduler notice or repair,
 * a completion, a resume). The session-event executor derives the `event` trigger;
 * clients cannot set it. Scheduled runs (`cron` trigger) are excluded: hook-mapped jobs
 * carry external content. Without owner authority such a turn still reads the
 * automations its caller scope can see.
 */
export function isHostSystemTurn(params: {
  trigger?: string;
  inputProvenance?: { kind?: string };
}): boolean {
  return params.trigger === "event" && params.inputProvenance?.kind === "internal_system";
}

/**
 * Offers the session's tool surface on every turn, so the provider prompt prefix
 * stays cacheable, and gates the calls this turn's authority does not cover.
 * Owner-only tools and a completion handoff's replayed requester policy are
 * per-turn authority; they never hide a tool definition.
 */
export function resolveTurnToolSurface(params: {
  /** Tools the full per-turn policy admits. */
  turnTools: AnyAgentTool[];
  /** The session surface, when per-turn policy narrows it; defaults to `turnTools`. */
  sessionTools?: AnyAgentTool[];
  ownerOnlyDenied: ReadonlySet<string>;
  readOnly?: boolean;
  ownerToolCurrentAssertion?: (toolName: string) => (() => void) | undefined;
  /**
   * The Gateway started this turn (see `isHostSystemTurn`), not a sender.
   * Its owner-only gate still serves the caller-scoped automation reads the
   * scheduler authorizes without an owner grant.
   */
  hostSystemTurn?: boolean;
}) {
  const deniedWrites = new Set<string>();
  if (params.readOnly) {
    for (const tool of params.turnTools) {
      const meta = getPluginToolMeta(tool);
      const mcp = meta?.mcp;
      const hints = mcp?.codexApproval?.annotations;
      if (
        meta?.sideEffecting ||
        (mcp?.operation === "tool" &&
          (hints?.readOnlyHint !== true || hints.destructiveHint === true))
      ) {
        deniedWrites.add(tool.name);
      }
    }
  }
  const turnAuthorizedNames = new Set(
    params.turnTools
      .filter((tool) => !params.ownerOnlyDenied.has(tool.name) && !deniedWrites.has(tool.name))
      .map((tool) => tool.name),
  );
  const turnAuthorized = (tool: { name: string }) => turnAuthorizedNames.has(tool.name);
  const turnPolicyTools = new Map(params.turnTools.map((tool) => [tool.name, tool]));
  const offered = params.sessionTools ?? params.turnTools;
  const tools = offered.map((tool) => {
    const readOnlyReason = `${tool.name} cannot perform this operation in a read-only session. Ask the user to change permissions before retrying.`;
    if (deniedWrites.has(tool.name)) {
      return markAgentToolExecutionUnavailable(
        copyAgentToolMetadata(tool, gateAgentToolExecution(tool, readOnlyReason)),
      );
    }
    if (turnAuthorized(tool)) {
      const assertOwnerCurrent = params.ownerToolCurrentAssertion?.(tool.name);
      const allowed = assertOwnerCurrent ? guardOwnerTool(tool, assertOwnerCurrent) : tool;
      if (params.readOnly && (isAutomationsToolName(tool.name) || tool.name === "message")) {
        const denied = gateAgentToolExecution(tool, readOnlyReason);
        return copyAgentToolMetadata(allowed, {
          ...allowed,
          execute: async (id, args, ...rest) => {
            const action = isRecord(args) ? readToolStringParam(args, "action") : undefined;
            const read =
              tool.name === "message"
                ? !isMutatingToolCall(tool.name, args)
                : action === "status" ||
                  action === "scratch_get" ||
                  (action !== undefined && CRON_SCOPED_READ_ACTIONS.includes(action));
            return read ? allowed.execute(id, args, ...rest) : denied.execute(id, args, ...rest);
          },
        });
      }
      return allowed;
    }
    const ownerOnly = params.ownerOnlyDenied.has(tool.name);
    // A completion handoff's requester policy may omit the tool; that denial wins.
    const turnTool = turnPolicyTools.get(tool.name);
    const scopedReads =
      ownerOnly &&
      params.hostSystemTurn === true &&
      turnTool !== undefined &&
      isAutomationsToolName(tool.name) &&
      // Cron's native preparer only repairs arguments; other preparers may perform work.
      (!turnTool.prepareArguments || turnTool.prepareArguments === prepareCronToolArguments) &&
      !turnTool.prepareBeforeToolCallParams &&
      !turnTool.finalizeBeforeToolCallParams;
    const gated = gateAgentToolExecution(
      tool,
      !turnTool
        ? `${tool.name} is not available during a child-completion turn because it is outside the authority carried from its requester. Do not retry ${tool.name}.`
        : scopedReads
          ? `On this system-started turn, ${tool.name} runs only the ${CRON_SCOPED_READ_ACTIONS.join(", ")} actions. Other actions need the owner's authority, and this turn was not started by the owner. Do not retry them.`
          : `${tool.name} needs the owner's authority, and this turn was not started by the owner. ${
              tool.requiredClientCaps?.length
                ? `Ask the owner to request it again from the open Control UI with ${tool.requiredClientCaps.join(", ")}.`
                : `Do not retry ${tool.name}.`
            }`,
    );
    // Copying hook metadata also copies the availability binding; re-mark the denial
    // so dependent affordances (for example collector spawns) never treat it as callable.
    // A split executor stays marked: only this turn's own reads pass, never descendants.
    return markAgentToolExecutionUnavailable(
      copyAgentToolMetadata(
        tool,
        scopedReads && turnTool
          ? { ...gated, execute: splitScopedReadExecutor(turnTool, gated) }
          : gated,
      ),
    );
  });
  return {
    tools,
    turnAuthorized,
    /** Policy-approved tools for descendant snapshots. */
    exportedTools: params.turnTools.filter(turnAuthorized),
    /** Tools this turn may call. */
    callableTools: offered.filter(turnAuthorized),
  };
}

/**
 * Without an owner grant the scheduler serves only caller-visible records;
 * management and every write keep their owner gate.
 */
function splitScopedReadExecutor(tool: AnyAgentTool, gated: AnyAgentTool): AnyAgentTool["execute"] {
  return async (toolCallId, args, ...rest) => {
    // Read the action exactly as the automations executor does.
    const action = isRecord(args) ? readToolStringParam(args, "action") : undefined;
    return action !== undefined && CRON_SCOPED_READ_ACTIONS.includes(action)
      ? await tool.execute(toolCallId, args, ...rest)
      : await gated.execute(toolCallId, args, ...rest);
  };
}
