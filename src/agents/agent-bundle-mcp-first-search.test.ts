import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { it, expect, vi } from "vitest";
import { openFixtureReceiptChannel } from "../../test/helpers/fixture-receipts.js";
import { materializeBundleMcpToolsForRun } from "./agent-bundle-mcp-materialize.js";
import { createSessionMcpRuntime } from "./agent-bundle-mcp-runtime.js";
import { writeListToolsMcpServer } from "./agent-bundle-mcp-stdio.test-support.js";
import {
  createToolSearchCatalogRef,
  registerHeadlessToolSearchCatalog,
} from "./tool-search-catalog.js";
import { resolveToolSearchConfig } from "./tool-search-config.js";
import { ToolSearchRuntime } from "./tool-search-runtime.js";

it(
  "awaits a due empty catalog recovery before the first tool search",
  { timeout: 30000 },
  async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mcp-first-search-"));
    const receipts = await openFixtureReceiptChannel();
    const filePath = path.join(dir, "server.mjs");
    const name = "fireflies_get_transcripts";
    try {
      await writeListToolsMcpServer(
        {
          filePath,
          logPath: path.join(dir, "fixture.log"),
          hangFirstInitializeMarkerPath: path.join(dir, "first"),
          tools: [
            { name, inputSchema: { type: "object", properties: { limit: { type: "integer" } } } },
          ],
          callToolResult: {
            content: [{ type: "text", text: "meeting-one, meeting-two" }],
            isError: false,
          },
        },
        receipts.endpoint,
      );
      for (let i = 0; i < 10; i++) {
        const runtime = createSessionMcpRuntime({
          sessionId: "first-" + i,
          workspaceDir: dir,
          cfg: {
            mcp: {
              servers: {
                fireflies: {
                  command: process.execPath,
                  args: [filePath],
                  connectionTimeoutMs: 1500,
                },
              },
            },
          },
        });
        try {
          if (i === 0) {
            expect((await runtime.getCatalog()).diagnostics?.[0]?.serverName).toBe("fireflies");
            const now = performance.now.bind(performance);
            vi.spyOn(performance, "now").mockImplementation(() => now() + 5001);
          }
          const run = await materializeBundleMcpToolsForRun({ runtime });
          try {
            const catalogRef = createToolSearchCatalogRef();
            registerHeadlessToolSearchCatalog({ catalogRef, tools: run.tools });
            const search = new ToolSearchRuntime({ catalogRef }, resolveToolSearchConfig());
            const hits = await search.search("fireflies");
            expect(hits.map((h) => h.id)).toContainEqual(expect.stringContaining(name));
            const match = hits.find((h) => h.id.includes(name));
            if (!match) {
              throw new Error("missing meeting tool");
            }
            expect(JSON.stringify(await search.call(match.id, { limit: 2 }))).toContain(
              "meeting-one, meeting-two",
            );
          } finally {
            await run.dispose();
          }
        } finally {
          vi.restoreAllMocks();
          await runtime.dispose();
        }
      }
    } finally {
      await receipts.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
