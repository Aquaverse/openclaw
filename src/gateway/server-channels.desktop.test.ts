import { expect, it, onTestFinished, vi } from "vitest";
import { createDeferred } from "../../test/helpers/promise.js";
import {
  createTestChannelRegistry,
  createTestChannelManager,
  createTestPlugin,
  waitForAbort,
} from "./server-channels.test-support.js";
it("separates desktop startup monitors by an event loop turn without waiting for exit", async () => {
  vi.stubEnv("OPENCLAW_LAUNCHD_LABEL", "ai.pepio");
  try {
    const ready = createDeferred();
    const events: string[] = [];
    const registry = createTestChannelRegistry(
      createTestPlugin({
        listAccountIds: () => ["one", "two"],
        startAccount: async ({ abortSignal }) => {
          events.push("start");
          setTimeout(() => events.push("timer"), 10);
          setImmediate(() => events.push("yield"));
          await waitForAbort(abortSignal);
        },
      }),
    );
    const manager = createTestChannelManager({
      getPluginRegistry: () => registry,
      deferStartupAccountStartsUntil: ready.promise,
    });
    onTestFinished(() => manager.stopChannel("discord"));
    await manager.startChannels();
    expect(events).toEqual([]);
    ready.resolve();
    for (let i = 0; i < 50 && events.length < 6; i++) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      });
    }
    expect(events).toEqual(["start", "yield", "timer", "start", "yield", "timer"]);
  } finally {
    vi.unstubAllEnvs();
  }
});
