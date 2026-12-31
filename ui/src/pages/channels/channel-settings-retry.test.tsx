import { createSignal, Show } from "solid-js";
import { it, vi, expect, onTestFinished } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { GatewayPageBinding } from "../../lib/gateway-page-binding.ts";
import { mountSolid } from "../../test-helpers/mount-solid.ts";
import { flush, waitForSolid } from "../../test-helpers/solid-settle.ts";
import {
  ChannelSettingsSlot,
  createChannelSettingsPresentation,
} from "./channel-settings-presentation.tsx";
import { createContext, createGateway, sources } from "./channels-page.test-support.ts";
import { createChannelsViewProps, channelSnapshot } from "./view.test-support.ts";

it("retries only failed WhatsApp settings and keeps the working view across reopen", async () => {
  onTestFinished(() => {
    for (const source of sources.splice(0)) {
      source.channels.dispose();
      source.runtimeConfig.dispose();
    }
  });
  const previous = i18n.getLocale();
  onTestFinished(() => i18n.setLocale(previous));
  await i18n.setLocale("zh-CN");
  const gateway = createGateway(["operator.admin"]);
  const { context } = createContext(gateway);
  const failure = new TypeError("Importing a module script failed.");
  const loadSettingsView = vi
    .fn(async (_placement: unknown, signal: AbortSignal) => ({
      signal,
      dispose: vi.fn(),
      view: {
        mount(node: HTMLElement) {
          node.textContent = "Ready";
          return { dispose: vi.fn(), update: vi.fn() };
        },
      },
    }))
    .mockRejectedValueOnce(failure)
    .mockRejectedValueOnce(failure);
  Object.assign(context, { plugins: { loadSettingsView } });
  const binding = new GatewayPageBinding(() => {}, {
    getGateway: () => gateway,
    onSnapshot: () => {},
  });
  const status = { running: true, connected: true };
  const save = vi.fn(),
    patch = vi.fn();
  const props = createChannelsViewProps(channelSnapshot({ whatsapp: status }), null, {
    onConfigSave: save,
    onConfigPatch: patch,
  });
  const [shown, show] = createSignal(true);
  const { container } = mountSolid(() => {
    const presentation = createChannelSettingsPresentation({
      getContext: () => context,
      getProps: () => props,
      getConnection: () => binding,
    });
    return (
      <Show when={shown()}>
        <ChannelSettingsSlot channelId="whatsapp" presentation={presentation} />
      </Show>
    );
  });
  const retry = () => container.querySelector<HTMLButtonElement>("button");
  await waitForSolid(() => expect(retry()?.textContent).toContain("重试"));
  expect(container.textContent).toContain("无法加载");
  retry()?.click();
  await waitForSolid(() => expect(loadSettingsView).toHaveBeenCalledTimes(2));
  await waitForSolid(() => expect(retry()).not.toBeNull());
  show(false);
  flush();
  show(true);
  flush();
  await waitForSolid(() => expect(container.textContent).toBe("Ready"));
  show(false);
  flush();
  show(true);
  flush();
  expect(loadSettingsView).toHaveBeenCalledTimes(3);
  expect(status).toEqual({ running: true, connected: true });
  expect(save).not.toHaveBeenCalled();
  expect(patch).not.toHaveBeenCalled();
});
