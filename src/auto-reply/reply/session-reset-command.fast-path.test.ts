import { expect, it, vi } from "vitest";
import { isResetAuthorizedForContext } from "../command-auth.js";
import { resolveAuthorizedSessionResetCommand } from "./session-reset-command.js";

// mock-isolation: Count authorization reads without loading channel account stores.
vi.mock("../command-auth.js", () => ({ isResetAuthorizedForContext: vi.fn(async () => false) }));

it("skips reset authority for ordinary text and never admits denied custom or slash resets", async () => {
  const run = (text: string, resetTriggers?: string[]) =>
    resolveAuthorizedSessionResetCommand({
      ctx: { commandText: text, rawText: text },
      agentId: "main",
      cfg: { session: { resetTriggers } },
      commandAuthorized: true,
      isGroup: false,
    });
  for (const text of ["hi", "查询任务", "NO_REPLY", "HEARTBEAT_OK"]) {
    expect((await run(text)).resetCommand.matchedResetTriggerLower).toBeUndefined();
  }
  expect(isResetAuthorizedForContext).not.toHaveBeenCalled();
  for (const text of ["/reset", "/reset soft", "重置"]) {
    const result = await run(text, text === "重置" ? [text] : undefined);
    expect(result.resetAuthorized).toBe(false);
    expect(result.resetCommand.matchedResetTriggerLower).toBeUndefined();
  }
  expect(isResetAuthorizedForContext).toHaveBeenCalledTimes(3);
});
