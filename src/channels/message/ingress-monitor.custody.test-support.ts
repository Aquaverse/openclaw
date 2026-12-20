import { expect, it, vi } from "vitest";
import { getPluginInstance } from "../../plugins/plugin-instance-scope.js";
import { markPluginRegistryActive } from "../../plugins/registry-lifecycle.js";
import { createOwnershipRecord } from "../../plugins/registry-ownership.test-support.js";
import { createRuntimeTestRegistry } from "../../plugins/registry-runtime.test-helpers.js";
import { createPluginRuntime } from "../../plugins/runtime/index.js";
import { createDeferredCore } from "../../shared/deferred.js";
import { closeOpenClawStateDatabaseAsync } from "../../state/openclaw-state-db.js";
import { withStateDirEnv } from "../../test-helpers/state-dir-env.js";
import type { ChannelIngressMonitorLifecycle } from "./ingress-monitor.js";
import { createMonitor, type StoredEvent } from "./ingress-monitor.test-harness.js";
import { createChannelIngressQueue } from "./ingress-queue.js";

it.each([
  "failure",
  "implicit",
  "inspection",
  "heartbeat",
  "resume",
  "late",
  "late-start",
  "abort",
  "retire",
  "direct",
] as const)("retains monitor custody across %s without granting fresh delivery", async (mode) => {
  await withStateDirEnv("ingress-plugin-", async ({ stateDir }) => {
    const builder = createRuntimeTestRegistry(createPluginRuntime());
    const record = createOwnershipRecord("test", { origin: "bundled" });
    const api = builder.createApi(record, { config: {} });
    const owner = getPluginInstance(record)!;
    markPluginRegistryActive(builder.registry);
    const service = owner.retainConsumer();
    const abort = new AbortController();
    const openQueue = () => api.runtime.state.openChannelIngressQueue<StoredEvent>({ stateDir });
    const runtimeQueue = openQueue();
    const queue = mode === "inspection" || mode === "late" ? openQueue : runtimeQueue;
    const refresh = vi.spyOn(runtimeQueue, "refreshClaim");
    const inspector = createChannelIngressQueue<StoredEvent>({ channelId: "test", stateDir });
    const entered = createDeferredCore();
    const finish = createDeferredCore();
    const seen: string[] = [];
    const errors: unknown[] = [];
    let lateLifecycle: ChannelIngressMonitorLifecycle | undefined;
    let directDelivery: Promise<void> | undefined;
    const monitor = owner.run(() =>
      createMonitor(
        queue,
        async (raw, lifecycle) => {
          seen.push(raw.id);
          if (raw.id !== "first") {
            return undefined;
          }
          entered.resolve();
          if (mode === "heartbeat" || mode === "late") {
            lateLifecycle = lifecycle;
            lifecycle.onAdoptionFinalizing();
            return { kind: "deferred" };
          }
          await finish.promise;
          if (mode === "failure") {
            throw new Error("delivery failed");
          }
          return undefined;
        },
        {
          admissionMode: mode === "late-start" ? "while-running" : "durable-after-stop",
          // Direct listeners must join even when the channel owns durable-delivery grace.
          waitForDeliveryIdleOnStop: mode !== "direct",
          abortSignal: abort.signal,
          inspectAsync: async (raw, context) => {
            if (mode === "inspection" && context.phase === "claim" && raw.id === "first") {
              entered.resolve();
              await finish.promise;
            }
            return { eventId: raw.id, laneKey: `lane:${raw.lane}` };
          },
          onError: (error) => errors.push(error),
        },
      ),
    );
    try {
      if (mode === "late-start") {
        monitor.start();
      }
      if (mode === "direct") {
        directDelivery = service.run(() =>
          monitor.dispatchDirect(async () => {
            entered.resolve();
            await finish.promise;
            seen.push("direct");
          }),
        );
      } else {
        await monitor.admit({ id: "first", lane: "a", text: "first" });
      }
      vi.useFakeTimers();
      monitor.start();
      await entered.promise;
      await monitor.waitForPumpIdle();
      owner.quiesce();
      if (mode === "direct") {
        // Retained service authority can finish accepted work, but cannot admit
        // a fresh interaction after this exact plugin instance quiesces.
        await expect(
          service.run(() =>
            monitor.dispatchDirect(async () => {
              seen.push("unexpected-direct");
            }),
          ),
        ).rejects.toThrow();
        const stopping = monitor.stop().then(() => seen.push("stopped"));
        await vi.advanceTimersByTimeAsync(0);
        expect(seen).toEqual([]);
        finish.resolve();
        await Promise.all([directDelivery, stopping]);
        expect(seen).toEqual(["direct", "stopped"]);
      } else if (mode === "late-start") {
        finish.resolve();
        await monitor.pause();
        service.run(() => monitor.start());
        owner.resume();
        expect(monitor.isRunning()).toBe(true);
        await service.run(() => monitor.admit({ id: "next", lane: "b", text: "next" }));
        await monitor.waitForIdle();
        expect(seen).toEqual(["first", "next"]);
      } else if (mode === "abort" || mode === "retire") {
        finish.resolve();
        await monitor.waitForIdle();
        service.release();
        if (mode === "abort") {
          abort.abort();
        }
        let disposed = false;
        const disposal = owner.dispose().then(() => {
          disposed = true;
        });
        await vi.advanceTimersByTimeAsync(4_000);
        expect(disposed).toBe(true);
        await disposal;
      } else if (mode === "resume") {
        await service.run(() => monitor.admit({ id: "next", lane: "b", text: "next" }));
        await monitor.waitForPumpIdle();
        expect(seen).not.toContain("next");
        owner.resume();
        finish.resolve();
        await monitor.waitForIdle();
        expect(seen).toEqual(["first", "next"]);
      } else if (mode === "heartbeat") {
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(refresh).toHaveBeenCalled();
        await expect(Promise.all(refresh.mock.results.map(({ value }) => value))).resolves.toEqual([
          true,
        ]);
        expect(errors).toEqual([]);
      } else if (mode !== "late") {
        finish.resolve();
        await vi.advanceTimersByTimeAsync(130_000);
        await monitor.waitForIdle();
        expect((await inspector.listClaims()).map((row) => row.id)).toEqual([]);
      }
      await expect(monitor.stop()).resolves.toBeUndefined();
      if (mode === "late") {
        await service.run(() => lateLifecycle?.onCancelled?.());
        expect(await inspector.listClaims()).toEqual([]);
        await expect(
          monitor.admit({ id: "unauthorized", lane: "c", text: "late" }),
        ).rejects.toThrow();
        await service.run(() => monitor.admit({ id: "late", lane: "c", text: "late" }));
        expect((await inspector.listPending()).map((row) => row.id)).toContain("late");
      }
    } finally {
      finish.resolve();
      await Promise.allSettled([monitor.stop(), directDelivery]);
      service.release();
      await owner.dispose();
      vi.useRealTimers();
      await closeOpenClawStateDatabaseAsync();
    }
  });
});
