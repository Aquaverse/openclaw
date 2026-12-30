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

it("bounds completed lookups only before a newer baseline and keeps live effects", () => {
  const source = {
    kind: "internal_system",
    sourceTool: "cron_execution",
    jobId: "a",
    runId: "live",
  } as const;
  const turn = (runId: string, jobId = "a") =>
    ({
      role: "user",
      timestamp: 1,
      content: "task",
      provenance: { ...source, runId, jobId },
    }) as const;
  const result = {
    role: "toolResult" as const,
    toolCallId: "lookup",
    toolName: "exec",
    isError: false,
    timestamp: 2,
    content: [{ type: "text" as const, text: "x".repeat(12000) }],
  };
  const human = {
    role: "user",
    timestamp: 1,
    content: "original instructions",
    provenance: { kind: "external_user" },
  } as const;
  const rows = [
    human,
    result,
    turn("1"),
    result,
    turn("2"),
    result,
    turn("3", "b"),
    result,
    turn("live"),
    result,
  ];
  const baseline = "task\nAutomation scratch (revision 3):\nverified";
  const projected = projectCronHistory(rows, source, baseline, true);
  expect(projected[0]).toBe(human);
  expect(projected[1]).not.toBe(result);
  const legacy = [{ role: "user" as const, content: "legacy", timestamp: 0 }, ...rows.slice(1)];
  expect(projectCronHistory(legacy, source, baseline, true)[1]).toBe(result);
  expect(projected.slice(2)).toEqual(rows.slice(4));
  expect(rows[1]).toBe(result);
  expect(projectCronHistory(rows, source, baseline)).toBe(rows);
  expect(
    projectCronHistory(
      rows,
      source,
      baseline + "\n[Scratch shortened for this prompt; reread]",
      true,
    ),
  ).toBe(rows);
});
