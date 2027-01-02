import type { Tool } from "@modelcontextprotocol/client";
import type { BundleMcpSession } from "./agent-bundle-mcp-runtime-shared.js";
import { getCatalogListTimeoutMs, listAllMcpTools } from "./mcp-catalog-listing.js";
import type { summarizeServerCapabilities } from "./mcp-metadata.js";
import type { NativeMcpClientContext } from "./native-mcp-runtime.js";

export async function listBundleSessionTools(params: {
  session: BundleMcpSession;
  discoveryContext?: NativeMcpClientContext;
  rawServer: unknown;
  requestTimeoutMs: number;
  signal: AbortSignal;
  capabilities: ReturnType<typeof summarizeServerCapabilities>;
  isMcpMethodNotFoundError: (error: unknown) => boolean;
}): Promise<Tool[]> {
  const { session, discoveryContext, capabilities } = params;
  const list = () =>
    listAllMcpTools(
      session.client,
      getCatalogListTimeoutMs(params.rawServer, params.requestTimeoutMs),
      params.signal,
    );
  try {
    if (!session.nativeBridge || !discoveryContext) {
      return await list();
    }
    const listing = session.nativeBridge.bind(discoveryContext);
    try {
      return await listing.initialize(list);
    } finally {
      await listing.detach();
    }
  } catch (error) {
    if (
      !capabilities.tools &&
      (capabilities.resources || capabilities.prompts) &&
      params.isMcpMethodNotFoundError(error)
    ) {
      return [];
    }
    throw error;
  }
}
