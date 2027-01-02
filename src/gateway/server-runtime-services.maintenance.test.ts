import { channel } from "node:diagnostics_channel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as hostMemory from "../infra/host-memory.js";
import * as workerCpu from "../infra/worker-cpu.js";
import { enqueueCommandInLane } from "../process/command-queue.js";
import {
  getActiveGatewayRootWorkCount,
  resetGatewayWorkAdmission,
  tryBeginGatewaySuspendAdmission,
} from "../process/gateway-work-admission.js";
import { createDeferredCore } from "../shared/deferred.js";
import {
  createGatewaySchedulerClock,
  createTestGatewayScheduler,
} from "../test-utils/gateway-scheduler-clock.js";
import { GatewayConnectionWork } from "./server-connection-work.js";
import {
  createLog,
  createTestCronState,
  createMaintenanceHandles,
  createPostReadyMaintenanceScheduleParams,
  resetRuntimeServiceMocks,
  runtimeServiceMocks,
} from "./server-runtime-services.test-harness.js";

// mock-isolation: Scheduler tests must not start channel or transcript repair lifetimes.
vi.mock("./server-startup-plugins.js", () => ({
  runGatewayPostReadyStartupMaintenance: vi.fn(async () => {}),
}));

const warmNavigation = vi.hoisted(() => vi.fn(async () => ({ plugins: [], diagnostics: [] })));
// mock-isolation: scheduling should not start the asset compiler or register browser views.
vi.mock("./control-ui-plugin-assets.js", () => ({ listControlUiPluginCatalog: warmNavigation }));

const warmReply = vi.hoisted(() => vi.fn(async () => undefined));
// mock-isolation: only the import schedule is under test.
vi.mock("../agents/prepared-model-catalog.js", () => ({}));
vi.mock("../agents/tools-effective-inventory.js", () => ({}));
vi.mock("../auto-reply/reply/session-reset-cleanup.js", () => ({}));
// Keep the actual agent and account-bound runtimes out of this scheduling test.
vi.mock("../auto-reply/reply/dispatch-from-config.runtime-loaders.js", () => ({
  loadGetReplyFromConfigRuntime: warmReply,
}));

const warmMcp = vi.hoisted(() => vi.fn(async () => undefined));
// Test module scheduling without importing an MCP client or opening a connection.
vi.mock("../agents/agent-bundle-mcp-runtime-modules.js", () => ({
  loadBundleMcpRuntimeModules: warmMcp,
}));

const { scheduleGatewayPostReadyMaintenance } = await import("./server-runtime-services.js");

beforeEach(() => {
  resetGatewayWorkAdmission();
  resetRuntimeServiceMocks();
});
afterEach(resetGatewayWorkAdmission);

describe("post-ready maintenance scheduling", () => {
  it.each([
    ["ai.pepio", 1],
    ["ai.pepio", 4],
    ["other", 1],
  ] as const)(
    "warms desktop navigation before maintenance and reclaims idle workers after warmup for %s with %i GiB",
    async (label, freeGiB) => {
      const available = vi
        .spyOn(hostMemory, "readHostFreeMemoryBytes")
        .mockReturnValue(freeGiB * 1024 ** 3);
      warmMcp.mockClear();
      warmNavigation.mockClear();
      warmReply.mockClear();
      const memory = vi.spyOn(hostMemory, "isConstrainedProcessLowOnMemory").mockReturnValue(false);
      vi.stubEnv("OPENCLAW_LAUNCHD_LABEL", label);
      const clock = createGatewaySchedulerClock();
      const scheduler = createTestGatewayScheduler(clock.clock);
      const pressure = channel("openclaw.memory.critical");
      const onTrim = vi.fn();
      pressure.subscribe(onTrim);
      const attached = createDeferredCore();
      const cron = { start: vi.fn(async () => undefined) };
      const params = createPostReadyMaintenanceScheduleParams({
        scheduler,
        cronState: createTestCronState(cron),
      });
      try {
        scheduleGatewayPostReadyMaintenance({
          ...params,
          waitForPostReadyWork: () => attached.promise,
          cronConfig: { mcp: { servers: { demo: { command: "demo" } } } },
        });
        const starting = clock.advanceBy(1);
        try {
          if (label === "ai.pepio") {
            await vi.waitFor(() => expect(warmNavigation).toHaveBeenCalledOnce());
          }
        } finally {
          attached.resolve();
          await starting;
        }
        expect(warmNavigation).toHaveBeenCalledTimes(label === "ai.pepio" ? 1 : 0);
        expect(cron.start).toHaveBeenCalledOnce();
        expect(onTrim).not.toHaveBeenCalled();
        const recovery = createDeferredCore();
        const busy = enqueueCommandInLane("background", () => recovery.promise);
        try {
          await clock.advanceBy(30000);
          expect(warmReply).not.toHaveBeenCalled();
          expect(warmMcp).not.toHaveBeenCalled();
          expect(warmNavigation).toHaveBeenCalledTimes(label === "ai.pepio" ? 1 : 0);
          expect(onTrim).not.toHaveBeenCalled();
        } finally {
          recovery.resolve();
          await busy;
        }
        await clock.advanceBy(1000);
        // Each idle task can defer while another holds root admission.
        await clock.advanceBy(1000);
        await clock.advanceBy(1000);
        expect(warmReply).not.toHaveBeenCalled();
        // Let both the pressure and normal idle windows elapse.
        for (let stage = 0; stage < 6; stage++) {
          await clock.advanceBy(2000);
        }
        await clock.advanceBy(60000);
        expect(warmNavigation).toHaveBeenCalledTimes(label === "ai.pepio" ? 1 : 0);
        expect(warmReply).not.toHaveBeenCalled();
        expect(warmMcp).not.toHaveBeenCalled();
        expect(onTrim.mock.calls.map(([critical]) => critical)).toEqual(
          label === "ai.pepio" ? [false] : [],
        );
        const sample = workerCpu.sampleTrackedWorkerMemory({ refresh: false });
        const workers = vi
          .spyOn(workerCpu, "sampleTrackedWorkerMemory")
          .mockReturnValue({ ...sample, workerCount: sample.workerCount + 10 });
        try {
          await clock.advanceBy(300000);
          if (label === "ai.pepio") {
            // Delayed cleanup can leave busy workers alive. Their count must not
            // become the new baseline when a smaller burst follows.
            await clock.advanceBy(4000);
            workers.mockReturnValue({ ...sample, workerCount: sample.workerCount + 5 });
            await clock.advanceBy(300000);
          }
        } finally {
          workers.mockRestore();
        }
        if (label === "ai.pepio") {
          expect(params.log.info).toHaveBeenCalledWith(
            expect.stringContaining("phase=before-idle-trim"),
          );
          expect(params.log.info).toHaveBeenCalledWith(
            expect.stringContaining("phase=after-idle-trim"),
          );
          expect(onTrim).toHaveBeenCalledTimes(3);
          expect(params.log.info).toHaveBeenCalledWith(expect.stringContaining("phase=idle "));
        }
        expect(cron.start).toHaveBeenCalledOnce();
      } finally {
        memory.mockRestore();
        available.mockRestore();
        pressure.unsubscribe(onTrim);
        vi.unstubAllEnvs();
        await scheduler.stop();
      }
    },
  );

  it("warms desktop MCP code within six idle seconds without opening a server", async () => {
    vi.stubEnv("OPENCLAW_LAUNCHD_LABEL", "ai.pepio");
    warmMcp.mockClear();
    const memory = vi.spyOn(hostMemory, "isConstrainedProcessLowOnMemory").mockReturnValue(false);
    const clock = createGatewaySchedulerClock();
    const scheduler = createTestGatewayScheduler(clock.clock);
    try {
      scheduleGatewayPostReadyMaintenance({
        ...createPostReadyMaintenanceScheduleParams({ scheduler }),
        cronConfig: {
          gateway: { controlUi: { enabled: false } },
          mcp: { servers: { demo: { command: "demo" } } },
        },
      });
      await clock.advanceBy(1);
      await clock.advanceBy(5000);
      await clock.advanceBy(1000);
      expect(warmMcp).toHaveBeenCalledOnce();
    } finally {
      memory.mockRestore();
      vi.unstubAllEnvs();
      await scheduler.stop();
    }
  });

  it("runs optional maintenance with an unbounded process memory limit", async () => {
    const constrainedMemory = vi.spyOn(process, "constrainedMemory").mockReturnValue(2 ** 64);
    const availableMemory = vi.spyOn(process, "availableMemory").mockReturnValue(128 * 1024 ** 2);
    const clock = createGatewaySchedulerClock();
    const scheduler = createTestGatewayScheduler(clock.clock);
    const { runGatewayPostReadyStartupMaintenance } = await import("./server-startup-plugins.js");
    vi.mocked(runGatewayPostReadyStartupMaintenance).mockClear();
    scheduleGatewayPostReadyMaintenance(createPostReadyMaintenanceScheduleParams({ scheduler }));
    try {
      await clock.advanceBy(1);
      await clock.advanceBy(1_000);
      await clock.advanceBy(1_000);
      expect(runGatewayPostReadyStartupMaintenance).toHaveBeenCalledOnce();
    } finally {
      await scheduler.stop();
      availableMemory.mockRestore();
      constrainedMemory.mockRestore();
    }
  });

  it.each(["recovery", "memory pressure"])("defers optional work during %s", async (cause) => {
    const lowMemory = vi
      .spyOn(hostMemory, "isConstrainedProcessLowOnMemory")
      .mockReturnValue(cause === "memory pressure");
    const clock = createGatewaySchedulerClock();
    const scheduler = createTestGatewayScheduler(clock.clock);
    const ready = createDeferredCore();
    const finishRecovery = createDeferredCore();
    let recovery: Promise<void> | undefined;
    const startMaintenance = vi.fn(async () => null);
    const cron = { start: vi.fn(async () => undefined) };
    const { runGatewayPostReadyStartupMaintenance } = await import("./server-startup-plugins.js");
    const facts = vi.fn();
    vi.mocked(runGatewayPostReadyStartupMaintenance).mockClear();
    const refreshWorkspaceModel = vi.fn(async () => {});
    const params = createPostReadyMaintenanceScheduleParams({
      scheduler,
      waitForPostReadyWork: () => ready.promise,
      scheduleSessionFactsBackfill: facts,
      startMaintenance,
      cronState: createTestCronState(cron),
    });
    params.startupMaintenance.refreshWorkspaceModel = refreshWorkspaceModel;
    scheduleGatewayPostReadyMaintenance(params);
    try {
      const pending = clock.advanceBy(1);
      await Promise.resolve();
      if (cause === "recovery") {
        recovery = enqueueCommandInLane("background", () => finishRecovery.promise);
      }
      ready.resolve();
      await pending;
      expect(refreshWorkspaceModel).not.toHaveBeenCalled();
      expect(runGatewayPostReadyStartupMaintenance).not.toHaveBeenCalled();
      expect(facts).toHaveBeenCalledOnce();
      expect(runtimeServiceMocks.warmGatewayDatabasePageCache).not.toHaveBeenCalled();
      expect(startMaintenance).toHaveBeenCalledOnce();
      expect(cron.start).toHaveBeenCalledOnce();
      await clock.advanceBy(1_000);
      expect(runGatewayPostReadyStartupMaintenance).not.toHaveBeenCalled();
      finishRecovery.resolve();
      await recovery;
      lowMemory.mockReturnValue(false);
      await clock.advanceBy(1_000);
      await clock.advanceBy(1_000);
      expect(refreshWorkspaceModel).toHaveBeenCalledOnce();
      expect(runGatewayPostReadyStartupMaintenance).toHaveBeenCalledOnce();
      expect(facts).toHaveBeenCalledOnce();
      expect(cron.start).toHaveBeenCalledOnce();
    } finally {
      ready.resolve();
      finishRecovery.resolve();
      await recovery;
      await scheduler.stop();
      lowMemory.mockRestore();
    }
  });

  it.skipIf(process.platform !== "linux")(
    "warms after readiness, repeats, and cancels with its Gateway",
    async () => {
      const clock = createGatewaySchedulerClock();
      const scheduler = createTestGatewayScheduler(clock.clock);
      const ready = createDeferredCore();
      const connectionWork = new GatewayConnectionWork();
      scheduleGatewayPostReadyMaintenance(
        createPostReadyMaintenanceScheduleParams({
          scheduler,
          signal: connectionWork.signal,
          isClosing: () => connectionWork.signal.aborted,
          waitForPostReadyWork: () => ready.promise,
        }),
      );
      const pending = clock.advanceBy(1);
      await Promise.resolve();
      expect(runtimeServiceMocks.warmGatewayDatabasePageCache).not.toHaveBeenCalled();
      ready.resolve();
      await pending;
      await clock.advanceBy(1_000);
      await clock.advanceBy(1_000);
      expect(runtimeServiceMocks.warmGatewayDatabasePageCache).toHaveBeenCalledTimes(1);
      await clock.advanceBy(15 * 60 * 1000);
      expect(runtimeServiceMocks.warmGatewayDatabasePageCache).toHaveBeenCalledTimes(2);
      connectionWork.beginClose();
      await scheduler.stop();
      await clock.advanceBy(15 * 60 * 1000);
      expect(runtimeServiceMocks.warmGatewayDatabasePageCache).toHaveBeenCalledTimes(2);
    },
  );

  it("starts cron and records memory when post-ready maintenance fails", async () => {
    const clock = createGatewaySchedulerClock();
    const scheduler = createTestGatewayScheduler(clock.clock);
    const cron = { start: vi.fn(async () => undefined) };
    const log = createLog();
    const recordPostReadyMemory = vi.fn();

    scheduleGatewayPostReadyMaintenance(
      createPostReadyMaintenanceScheduleParams({
        scheduler,
        startMaintenance: vi.fn(async () => {
          throw new Error("timers unavailable");
        }),
        cronState: createTestCronState(cron),
        log,
        recordPostReadyMemory,
      }),
    );
    await clock.advanceBy(1);

    expect(log.warn).toHaveBeenCalledWith(
      "gateway post-ready maintenance startup failed: Error: timers unavailable",
    );
    expect(cron.start).toHaveBeenCalledTimes(1);
    expect(recordPostReadyMemory).toHaveBeenCalledTimes(1);
  });

  it("clears delayed maintenance handles when close starts during maintenance startup", async () => {
    const clock = createGatewaySchedulerClock();
    const scheduler = createTestGatewayScheduler(clock.clock);
    const connectionWork = new GatewayConnectionWork();
    const started = createDeferredCore();
    const pendingMaintenance = createDeferredCore<ReturnType<typeof createMaintenanceHandles>>();
    const startMaintenance = vi.fn(() => {
      started.resolve();
      return pendingMaintenance.promise;
    });
    const applyMaintenance = vi.fn();
    const cron = { start: vi.fn(async () => undefined) };
    const recordPostReadyMemory = vi.fn();

    scheduleGatewayPostReadyMaintenance(
      createPostReadyMaintenanceScheduleParams({
        scheduler,
        signal: connectionWork.signal,
        delayMs: 25,
        isClosing: () => connectionWork.signal.aborted,
        startMaintenance,
        applyMaintenance,
        cronState: createTestCronState(cron),
        recordPostReadyMemory,
      }),
    );

    const pendingWake = clock.advanceBy(25);
    await started.promise;
    expect(startMaintenance).toHaveBeenCalledTimes(1);

    connectionWork.beginClose();
    let stopped = false;
    const stopping = scheduler.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    const maintenance = createMaintenanceHandles();
    pendingMaintenance.resolve(maintenance);
    await pendingWake;
    await stopping;

    expect(applyMaintenance).not.toHaveBeenCalled();
    expect(maintenance.startMediaCleanup).not.toHaveBeenCalled();
    expect(maintenance.stopPeriodicTasks).toHaveBeenCalledTimes(1);
    expect(cron.start).not.toHaveBeenCalled();
    expect(recordPostReadyMemory).not.toHaveBeenCalled();
  });

  it("cancels unadmitted maintenance without reopening the suspension fence", async ({
    signal,
  }) => {
    const clock = createGatewaySchedulerClock();
    const scheduler = createTestGatewayScheduler(clock.clock);
    const connectionWork = new GatewayConnectionWork();
    const suspension = tryBeginGatewaySuspendAdmission(() => {});
    expect(suspension?.commit()).toBe(true);
    const release = () => suspension?.release();
    signal.addEventListener("abort", release, { once: true });
    const startMaintenance = vi.fn(async () => null);
    const log = createLog();
    scheduleGatewayPostReadyMaintenance(
      createPostReadyMaintenanceScheduleParams({
        scheduler,
        signal: connectionWork.signal,
        isClosing: () => connectionWork.signal.aborted,
        startMaintenance,
        log,
      }),
    );
    const pendingWake = clock.advanceBy(1);
    try {
      expect(getActiveGatewayRootWorkCount()).toBe(0);
      scheduler.beginClose();
      connectionWork.beginClose();
      await scheduler.stop();
      await pendingWake;
      expect(startMaintenance).not.toHaveBeenCalled();
      expect(log.warn).not.toHaveBeenCalled();
    } finally {
      release();
      connectionWork.beginClose();
      await scheduler.stop();
      signal.removeEventListener("abort", release);
    }
  });
});
