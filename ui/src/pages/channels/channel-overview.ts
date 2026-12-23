import type { ApplicationContext } from "../../app/context.ts";
import { hasOperatorPairingAccess } from "../../app/operator-access.ts";
import type { ChannelCapability } from "../../lib/channels/index.ts";

// The overview only needs the configuration snapshot. The detail editor owns schema demand.
export function ensureChannelOverview(
  context: ApplicationContext,
  channelCapability: ChannelCapability,
) {
  const gateway = context.gateway.snapshot;
  const channels = channelCapability.state;
  const config = context.runtimeConfig.state;
  if (!channels.channelsSnapshot && !channels.channelsLoading) {
    void channelCapability.refresh(false);
  }
  if (
    hasOperatorPairingAccess(gateway.hello?.auth ?? null) &&
    !channels.pairingSnapshot &&
    !channels.pairingLoading
  ) {
    void channelCapability.refreshPairing();
  }
  if (!config.configSnapshot && !config.configLoading) {
    void context.runtimeConfig.ensureLoaded();
  }
}
