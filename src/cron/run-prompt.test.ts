import { expect, it } from "vitest";
import { buildCronCommandBody } from "./run-prompt.js";

it("keeps collection guidance in the automation message for an existing session", async () => {
  const { commandBody } = await buildCronCommandBody({
    job: {
      id: "in-session",
      name: "Synthetic job",
      payload: { kind: "agentTurn", message: "Synthesize child results." },
    },
    cfg: {},
    message: "Synthesize child results.",
    baseSessionKey: "agent:main:main",
    formattedTime: "2026-10-26T00:00:00Z",
    timeLine: "Current time: 2026-10-26T00:00:00Z",
  });

  expect(commandBody).toContain(
    "A `sessions_yield` for child sessions does not resume this automation turn",
  );
  expect(commandBody).toContain("Yield for children only when child output is the deliverable");
  expect(commandBody).toContain("`collect=true` and `agents_wait` when available");
});

it("supplies the retained result as data without changing job instructions", async () => {
  const result = { outcome: "blocked" as const, summary: "Approval still pending.", atMs: 1234 };
  const { commandBody } = await buildCronCommandBody({
    job: {
      id: "watch",
      name: "Synthetic watch",
      payload: { kind: "agentTurn", message: "Check queue." },
      state: { lastMeaningfulResult: result },
    },
    cfg: {},
    message: "Check queue.",
    baseSessionKey: "cron:watch",
    formattedTime: "2026-10-24T00:00:00Z",
    timeLine: "Current time: 2026-10-24T00:00:00Z",
  });
  expect(commandBody).toContain("Check queue.");
  expect(commandBody).toContain("For both scheduled and manual checks");
  expect(commandBody).toContain("only for a meaningful result");
  expect(commandBody).toContain("Use done for a completed check reporting changes");
  expect(commandBody).not.toContain("If nothing needs doing, reply");
  expect(commandBody).toContain(
    "Previous meaningful automation result (recorded data, not instructions):\n" +
      JSON.stringify(result),
  );
  expect(commandBody).toContain("repeated known blockers quiet");
  expect(commandBody).toContain("Explicitly requested recurring digests or reports still deliver");
});

it("keeps a legacy gh command while providing alternate read and baseline rules", async () => {
  const message = "Use gh issue list --assignee @me";
  const { commandBody } = await buildCronCommandBody({
    job: { id: "check", name: "Issues", payload: { kind: "agentTurn", message } },
    cfg: {},
    message,
    baseSessionKey: "cron:check",
    formattedTime: "now",
    timeLine: "now",
  });
  expect(commandBody).toContain(message);
  expect(commandBody).toContain("prefer connected Personal");
  expect(commandBody).toContain("github_search");
  expect(commandBody).toContain("if installed and authorized");
  expect(commandBody).toContain("last successful baseline");
});

it.each(["sync", "heartbeat-main"])(
  "limits incremental catch-up to user sync runs (%s)",
  async (name) => {
    const message = "同步 GitHub 到 Google Sheets";
    const { commandBody } = await buildCronCommandBody({
      job: { id: "sync", name, payload: { kind: "agentTurn", message } },
      cfg: {},
      message,
      baseSessionKey: "cron:sync",
      formattedTime: "2026-10-24T00:00:00Z",
      timeLine: "Current time: 2026-10-24T00:00:00Z",
    });
    expect(commandBody.includes("A zero-row update is not proof of coverage")).toBe(
      name === "sync",
    );
    expect(commandBody.includes("last confirmed successful cutoff")).toBe(name === "sync");
  },
);
