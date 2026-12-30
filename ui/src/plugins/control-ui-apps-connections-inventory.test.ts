import { expect, it, vi } from "vitest";
import { createProfileAppearanceGateway } from "../app/app-shell-gateway.test-support.ts";
import { createConnectionsInventory } from "./control-ui-apps-connections-inventory.ts";

it("joins presentation with initial verification and publishes normal account reads together", async () => {
  const { snapshot } = createProfileAppearanceGateway("first");
  const accounts = Promise.withResolvers<void>();
  const read = vi.fn(() => [accounts.promise]);
  const verify = vi.fn();
  const setReady = vi.fn();
  const inventory = createConnectionsInventory({
    setReady,
    read,
    verify,
    sync: () => accounts.promise,
    resetLogin: vi.fn(),
    clearAccounts: vi.fn(),
  });
  vi.useFakeTimers();
  try {
    inventory.apply(snapshot);
    inventory.present();
    await vi.advanceTimersByTimeAsync(250);
    expect(setReady).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    accounts.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(setReady).toHaveBeenCalledExactlyOnceWith(true);
    expect(read).toHaveBeenCalledOnce();
    inventory.present();
    expect(verify).toHaveBeenCalledOnce();
  } finally {
    inventory.dispose();
    vi.useRealTimers();
  }
});
