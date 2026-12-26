import { expectDefined } from "@openclaw/normalization-core";
import { setPluginToolMeta } from "../plugins/tool-metadata.js";
import { fakeTool } from "./test-helpers/fake-tool.js";
import { ToolSearchRuntime } from "./tool-search-runtime.js";
import {
  createToolSearchCatalogRef,
  createToolSearchTools,
  registerHeadlessToolSearchCatalog,
  resolveToolSearchConfig,
  TOOL_CALL_RAW_TOOL_NAME,
  TOOL_DESCRIBE_RAW_TOOL_NAME,
  TOOL_SEARCH_RAW_TOOL_NAME,
} from "./tool-search.js";
import type { AnyAgentTool } from "./tools/common.js";

export function runtimeFor(ctx: ConstructorParameters<typeof ToolSearchRuntime>[0]) {
  return new ToolSearchRuntime(ctx, resolveToolSearchConfig(ctx.config));
}

export function controlCalls(ctx: Parameters<typeof createToolSearchTools>[0]) {
  const tools = createToolSearchTools(ctx);
  const find = (name: string) =>
    expectDefined(
      tools.find((tool) => tool.name === name),
      name,
    );
  const call = find(TOOL_CALL_RAW_TOOL_NAME);
  const search = find(TOOL_SEARCH_RAW_TOOL_NAME);
  const describeTool = find(TOOL_DESCRIBE_RAW_TOOL_NAME);
  let sequence = 0;
  const execute = (tool: AnyAgentTool, input: Record<string, unknown>) =>
    tool.execute(`control-${++sequence}`, input);
  return {
    call,
    search: (input: Record<string, unknown>) => execute(search, input),
    describe: (id: string) => execute(describeTool, { id }),
    dispatch: (id: string, args?: Record<string, unknown>) =>
      execute(call, { id, ...(args === undefined ? {} : { args }) }),
  };
}

export function headlessFixture(tools: AnyAgentTool[]) {
  const catalogRef = createToolSearchCatalogRef();
  registerHeadlessToolSearchCatalog({ catalogRef, tools });
  return {
    catalogRef,
    runtime: runtimeFor({ catalogRef }),
    ...controlCalls({ catalogRef }),
  };
}

export function pluginTool(
  name: string,
  description: string,
  pluginId = "fake-catalog",
): AnyAgentTool {
  const tool = fakeTool(name, description);
  setPluginToolMeta(tool, { pluginId, optional: true });
  return tool;
}

export function resultDetails(result: { details?: unknown }): Record<string, unknown> {
  if (!result.details || typeof result.details !== "object") {
    throw new Error("Expected result details");
  }
  return result.details as Record<string, unknown>;
}
