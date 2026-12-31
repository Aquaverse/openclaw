import { it, expect } from "vitest";
import { DEFAULT_PROACTIVE_PROMPT } from "../../cron/default-proactive-prompt.js";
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
  const baseline = "task\nAutomation scratch (revision 4):\ncomplete";
  const compact = projectCronHistory(retained, source, baseline, true);
  expect(compact[1]).not.toBe(lookup);
  expect(compact.slice(2)).toEqual(retained.slice(2));
  expect(projectCronHistory(retained, source, baseline)).toBe(retained);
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
  expect(projected[2]).toBe(rows[4]);
  expect(projected[3]).not.toBe(result);
  expect(projected.slice(4)).toEqual(rows.slice(6));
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

it("bounds only a default empty maintenance read, retaining the latest user and live turns", () => {
  const input = {
    kind: "internal_system",
    sourceTool: "cron_execution",
    maintenance: true,
    jobId: "job",
    runId: "live",
  } as const;
  const prompt = "[cron:job heartbeat-main] " + DEFAULT_PROACTIVE_PROMPT + "\nCurrent time: now";
  const chat = (id: number) => ({ role: "user" as const, content: "message " + id, timestamp: id });
  const old = Array.from({ length: 390 }, (_, i) => chat(i));
  const tick = (runId: string) => ({ ...chat(1), provenance: { ...input, runId } });
  const history = [...old, ...Array.from({ length: 10 }, (_, i) => tick(String(i))), tick("live")];
  const projected = projectCronHistory(history, input, prompt);
  expect(projected.length).toBeLessThan(20);
  expect(projected).toContain(old.at(-1));
  expect(projected.at(-1)).toBe(history.at(-1));
  expect(history).toHaveLength(401);
  for (const suffix of [
    "\nAutomation scratch (revision 4):\nsync",
    "\nPending session notices: hi",
    "\n\nThe previous attempt was interrupted by a Gateway restart. Continue the unfinished task.",
    "\nPrevious meaningful automation result: draft",
  ]) {
    expect(projectCronHistory(history, input, prompt + suffix)).toBe(history);
  }
  expect(projectCronHistory(history, input, prompt, false, true)).toBe(history);
});
