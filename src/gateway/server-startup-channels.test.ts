import { afterEach, expect, it, vi } from "vitest";
import { scheduleStartupChannels } from "./server-startup-channels.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

it.each(["ready", "closing", "aborted", "other"])(
  "schedules channel work under the existing startup owner: %s",
  async (mode) => {
    vi.stubEnv("OPENCLAW_LAUNCHD_LABEL", mode === "other" ? "other" : "ai.pepio");
    const ready = Promise.withResolvers<void>();
    const controller = new AbortController();
    const startChannels = vi.fn(async () => {});
    let closing = false;
    let tracked: Promise<unknown> | undefined;
    scheduleStartupChannels(
      {
        trackStartupWork(run) {
          const pending = run(controller.signal);
          tracked = pending;
          return pending;
        },
        waitForPostReadyWork: () => ready.promise,
        shouldStartChannels: () => !closing,
        startChannels,
        logChannels: { info: vi.fn(), error: vi.fn() },
      },
      false,
    );
    expect(startChannels).toHaveBeenCalledTimes(mode === "other" ? 1 : 0);
    closing = mode === "closing";
    if (mode === "aborted") {
      controller.abort();
    }
    ready.resolve();
    await tracked;
    expect(startChannels).toHaveBeenCalledTimes(mode === "ready" || mode === "other" ? 1 : 0);
  },
);
