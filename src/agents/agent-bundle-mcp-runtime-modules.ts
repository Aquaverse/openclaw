import { setImmediate as nextTurn } from "node:timers/promises";
import { createLazyImportLoader } from "../shared/lazy-promise.js";

export const loadBundleMcpRuntimeModules = createLazyImportLoader(async () => {
  // Split cold SDK, validator and transport evaluation across event loop turns.
  const client = await import("@modelcontextprotocol/client");
  await nextTurn();
  const validator = await import("./mcp-json-schema-validator.js");
  await nextTurn();
  const [catalog, elicitation, lifecycle, errors, transport, nativeConnect, nativeClient] =
    await Promise.all([
      import("./agent-bundle-mcp-catalog-projection.js"),
      import("./mcp-client-elicitation.runtime.js"),
      import("./mcp-client-lifecycle.js"),
      import("./mcp-error.js"),
      import("./mcp-transport.js"),
      import("./native-mcp-connect.js"),
      import("./native-mcp-runtime-client.js"),
    ]);
  return {
    client,
    catalog,
    elicitation,
    lifecycle,
    errors,
    validator,
    transport,
    nativeConnect,
    nativeClient,
  };
}).load;
