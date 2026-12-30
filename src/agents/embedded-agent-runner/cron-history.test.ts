import { it, expect } from "vitest";
import { projectCronHistory } from "./cron-history.js";
it("keeps a stable small schema prefix from the first repeat and preserves live retry results", () => {
  const source = {
    kind: "internal_system",
    sourceTool: "cron_execution",
    jobId: "job",
    runId: "live",
  } as const;
  const user = (runId: string, jobId = "job") => ({
    role: "user" as const,
    content: "task",
    timestamp: 1,
    provenance: { ...source, jobId, runId },
  });
  const schema = {
    role: "toolResult" as const,
    toolName: "tool_describe",
    toolCallId: "id",
    timestamp: 2,
    isError: false,
    content: [{ type: "text" as const, text: "x".repeat(5000) }],
  };
  const rows = [user("old"), schema, user("other", "other"), schema, user("live"), schema];
  const projected = projectCronHistory(
    rows,
    source,
    "task\nAutomation scratch (revision 4):\ncomplete",
  );
  expect(projected[1]).not.toBe(schema);
  expect(projected.slice(2)).toEqual(rows.slice(2));
  expect(rows[1]).toBe(schema);
  expect(projectCronHistory(rows, source, "task")).toEqual(projected);
  const lookup = { ...schema, toolName: "github_search" };
  const retained = [user("old"), lookup, user("live"), schema];
  expect(projectCronHistory(retained, source, "task")).toBe(retained);
  expect(projectCronHistory(rows, { ...source, maintenance: true }, "task")).toBe(rows);
  expect(projectCronHistory(rows, undefined, "task")).toBe(rows);
});
