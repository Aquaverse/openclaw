import { expect, it } from "vitest";
import {
  createAssistant,
  createAssistantResultStream,
  createTestSession,
  registerAgentSessionLoopTestLifecycle,
  streamMocks,
  testModel,
} from "./agent-session-loop-correctness.test-support.js";
import { SessionManager } from "./session-manager.js";
import { SettingsManager } from "./settings-manager.js";

registerAgentSessionLoopTestLifecycle();

it.each([
  { count: 450, threshold: 450, fail: false, expected: true },
  { count: 448, threshold: 450, fail: false, expected: true },
  { count: 446, threshold: 450, fail: false, expected: false },
  { count: 514, threshold: 450, fail: true, expected: false },
  { count: 450, threshold: undefined, fail: false, expected: false },
])(
  "checks message pressure before dispatch ($count, $threshold, failure=$fail)",
  async ({ count, threshold, fail, expected }) => {
    const model = { ...testModel, contextWindow: 128000 };
    const sessionManager = SessionManager.inMemory();
    for (let i = 0; i < count / 2; i++) {
      sessionManager.appendMessage({ role: "user", content: "note " + i, timestamp: i * 2 + 1 });
      sessionManager.appendMessage(
        createAssistant(model, [{ type: "text", text: "ok" }], "stop", 100),
      );
    }
    const original = sessionManager.getEntries().slice();
    const { session } = await createTestSession({
      model,
      sessionManager,
      settingsManager: SettingsManager.inMemory({
        compaction: { enabled: true, keepRecentTokens: 20000 },
        retry: { enabled: false },
      }),
    });
    session.messageCompactionThreshold = threshold;
    const requests: number[] = [];
    let summaries = 0;
    let attempts = 0;
    session.subscribe((event) => {
      if (event.type === "compaction_start") {
        attempts++;
      }
    });
    streamMocks.streamSimple.mockImplementation((activeModel, context) => {
      if (session.isCompacting) {
        summaries++;
        if (fail) {
          throw new Error("summary unavailable");
        }
      } else {
        requests.push(context.messages.length);
      }
      return createAssistantResultStream(
        createAssistant(
          activeModel,
          [
            {
              type: "text",
              text: session.isCompacting ? "Earlier project notes summarized." : "ACK",
            },
          ],
          "stop",
          100,
        ),
      );
    });
    await session.prompt("continue");
    expect(requests).toHaveLength(1);
    if (expected && count !== 448) {
      expect(requests[0]).toBeLessThan(450);
    } else {
      expect(requests[0]).toBe(count + 1);
    }
    expect(attempts).toBe(expected || fail ? 1 : 0);
    expect(summaries > 0).toBe(expected || fail);
    expect(sessionManager.getEntries().some((entry) => entry.type === "compaction")).toBe(expected);
    expect(sessionManager.getEntries().slice(0, count)).toEqual(original);
  },
);
