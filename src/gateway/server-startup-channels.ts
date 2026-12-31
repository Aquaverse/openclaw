import type { startGatewaySidecars } from "./server-startup-sidecars.js";
import { measureStartup } from "./server-startup-trace.js";

export function scheduleStartupChannels(
  params: Pick<
    Parameters<typeof startGatewaySidecars>[0],
    | "trackStartupWork"
    | "waitForPostReadyWork"
    | "startupTrace"
    | "shouldStartChannels"
    | "startChannels"
    | "logChannels"
  >,
  skipChannels: boolean,
) {
  // Accounts prepare independently; the startup owner releases their existing
  // start gate after retained inputs acquire ordinary queue custody.
  void params
    .trackStartupWork(async (signal) => {
      if (
        !skipChannels &&
        process.env.OPENCLAW_LAUNCHD_LABEL === "ai.pepio" &&
        params.waitForPostReadyWork
      ) {
        await measureStartup(
          params.startupTrace,
          "sidecars.channel-ready-wait",
          params.waitForPostReadyWork,
        );
        if (signal.aborted) {
          return;
        }
      }
      return measureStartup(params.startupTrace, "sidecars.channels", async () => {
        const shouldStartChannels = params.shouldStartChannels?.() !== false;
        const channelStart = skipChannels
          ? measureStartup(params.startupTrace, "sidecars.channel-skip", () =>
              params.logChannels.info(
                "skipping channel start (OPENCLAW_SKIP_CHANNELS=1 or OPENCLAW_SKIP_PROVIDERS=1)",
              ),
            )
          : shouldStartChannels
            ? measureStartup(params.startupTrace, "sidecars.channel-start", params.startChannels)
            : Promise.resolve();
        await channelStart;
      });
    })
    .catch((err: unknown) => params.logChannels.error(`channel startup failed: ${String(err)}`));
}
