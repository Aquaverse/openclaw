import { defineSolidPage } from "../../app-route-types.tsx";
import type { ApplicationContext } from "../../app/context.ts";

export const page = defineSolidPage(
  "channels",
  () => import("./channels-page.tsx").then((module) => module.ChannelsPage),
  {
    loader: (context: ApplicationContext) => {
      void Promise.all([
        import("../../lib/channels/index.ts").then(({ createChannelCapability }) =>
          context.acquireChannels(createChannelCapability).refresh(false),
        ),
        context.runtimeConfig.ensureLoaded(),
      ]).catch(() => undefined);
    },
  },
);
