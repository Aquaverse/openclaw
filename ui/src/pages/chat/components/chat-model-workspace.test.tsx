/* @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { brandProductText } from "../../../product-branding.ts";
import { installModelPickerLayout } from "../../../test-helpers/model-picker-layout.ts";
import { flush } from "../../../test-helpers/solid-settle.ts";
import {
  modelOption,
  modelPickerProps,
  mountModelPicker,
  waitForModelMenu,
} from "./chat-model-picker.test-support.tsx";

beforeEach(installModelPickerLayout);
afterEach(() => {
  delete document.documentElement.dataset.askpepioAccount;
  vi.unstubAllGlobals();
});

it.each([true, false])(
  "refreshes on open only for account-managed pages (%s) without waiting for the network",
  async (managed) => {
    const request = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", request);
    if (managed) {
      document.documentElement.dataset.askpepioAccount = "true";
    }
    const { container } = mountModelPicker({
      modelOptions: [
        modelOption("fixture", "current", { agentRuntimeId: "openclaw", agentRuntime: "openclaw" }),
      ],
    });
    const trigger = container.querySelector<HTMLElement>("[data-chat-model-select]")!;
    expect(request).not.toHaveBeenCalled();
    trigger.click();
    flush();
    await waitForModelMenu(container);
    expect(
      container.querySelector("[data-chat-model-option]")?.getAttribute("aria-label"),
    ).toContain(brandProductText("OpenClaw"));
    if (managed) {
      expect(request).toHaveBeenCalledWith(
        "/__askpepio/models/refresh",
        expect.objectContaining({ method: "POST", redirect: "error" }),
      );
    } else {
      expect(request).not.toHaveBeenCalled();
    }
    trigger.click();
    flush();
    expect(request).toHaveBeenCalledTimes(managed ? 1 : 0);
  },
);

it("lets the user select a newly published model without reopening", async () => {
  document.documentElement.dataset.askpepioAccount = "true";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 204 })),
  );
  const props = modelPickerProps({ modelOptions: [modelOption("fixture", "current")] });
  const { container, update } = mountModelPicker(props);
  container.querySelector<HTMLElement>("[data-chat-model-select]")!.click();
  await waitForModelMenu(container);
  update({ ...props, modelOptions: [...props.modelOptions, modelOption("fixture", "new")] });
  container.querySelector<HTMLElement>('[data-chat-model-option="fixture/new"]')!.click();
  flush();
  expect(props.onModelSelect).toHaveBeenCalledWith("fixture/new", "main", undefined);
});

it.each(["true", "false"])(
  "rereads the scoped catalog even after startup already refreshed it (changed=%s)",
  async (changed) => {
    document.documentElement.dataset.askpepioAccount = "true";
    const onOpen = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(null, {
            status: 204,
            headers: { "X-AskPepio-Models-Changed": changed },
          }),
      ),
    );
    const { container } = mountModelPicker(
      modelPickerProps({ onOpen, modelOptions: [modelOption("fixture", "current")] }),
    );
    container.querySelector<HTMLElement>("[data-chat-model-select]")!.click();
    await waitForModelMenu(container);
    await vi.waitFor(() => expect(onOpen).toHaveBeenCalledWith(true));
  },
);

it("aborts discovery on picker disposal and ignores a late account response", async () => {
  document.documentElement.dataset.askpepioAccount = "true";
  const response = Promise.withResolvers<Response>();
  let signal: AbortSignal | null | undefined;
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    signal = init.signal;
    return response.promise;
  });
  const onOpen = vi.fn();
  const { container, unmount } = mountModelPicker({
    onOpen,
    modelOptions: [modelOption("fixture", "current")],
  });
  container.querySelector<HTMLElement>("[data-chat-model-select]")!.click();
  await waitForModelMenu(container);
  expect(signal?.aborted).toBe(false);
  unmount();
  expect(signal?.aborted).toBe(true);
  response.resolve(
    new Response(null, { status: 204, headers: { "X-AskPepio-Models-Changed": "true" } }),
  );
  await response.promise;
  expect(onOpen).not.toHaveBeenCalledWith(true);
});
