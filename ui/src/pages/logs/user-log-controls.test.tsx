/* @vitest-environment jsdom */
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { mountSolid } from "../../test-helpers/mount-solid.ts";
import { UserLogControls } from "./user-log-controls.tsx";

afterEach(() => vi.unstubAllGlobals());

it("keeps standalone and production logs free of upload actions", async () => {
  for (const webkit of [
    undefined,
    { messageHandlers: { openclawDeviceSettings: { postMessage: async () => null } } },
  ]) {
    vi.stubGlobal("webkit", webkit);
    const view = mountSolid(() => <UserLogControls />);
    flush();
    await Promise.resolve();
    expect(view.container.textContent).toBe("");
    view.unmount();
  }
});

it("reflects native approval, cancellation and deletion", async () => {
  let accept = false;
  const postMessage = vi.fn(async ({ action }: { action: string }) => ({
    enabled: action === "enable" && accept,
    failed: false,
    deleted: action === "delete",
    deletionFailed: false,
  }));
  vi.stubGlobal("webkit", { messageHandlers: { openclawDeviceSettings: { postMessage } } });
  const view = mountSolid(() => <UserLogControls />);
  flush();
  const toggle = () => view.container.querySelector<HTMLInputElement>("input")!;
  await vi.waitFor(() => expect(toggle()?.checked).toBe(false));
  toggle().click();
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(toggle().getAttribute("aria-disabled")).toBeNull());
  expect(toggle().checked).toBe(false);
  accept = true;
  toggle().click();
  await vi.waitFor(() => expect(toggle().checked).toBe(true));
  view.container.querySelector("button")!.click();
  await vi.waitFor(() => expect(toggle().checked).toBe(false));
  expect(postMessage.mock.calls.map(([m]) => m.action)).toEqual([
    "status",
    "enable",
    "enable",
    "delete",
  ]);
  view.unmount();
});

it("shows the native default without enabling it again and respects a manual opt-out", async () => {
  let enabled = true;
  const postMessage = vi.fn(async ({ action }: { action: string }) => {
    if (action === "disable") {
      enabled = false;
    }
    return { enabled, failed: false, deleted: false, deletionFailed: false };
  });
  vi.stubGlobal("webkit", { messageHandlers: { openclawDeviceSettings: { postMessage } } });
  for (const expected of [true, false]) {
    const view = mountSolid(() => <UserLogControls />);
    flush();
    const toggle = () => view.container.querySelector<HTMLInputElement>("input");
    await vi.waitFor(() => expect(toggle()?.checked).toBe(expected));
    if (expected) {
      toggle()?.click();
      await vi.waitFor(() => expect(toggle()?.checked).toBe(false));
    }
    view.unmount();
  }
  expect(postMessage.mock.calls.map(([message]) => message.action)).toEqual([
    "status",
    "disable",
    "status",
  ]);
});
