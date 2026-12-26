import { it, expect, vi } from "vitest";
import { cronHandlers } from "./cron.js";
import {
  agentTurnCronParams,
  createCronTestContext,
  createCronTestInvoker,
  createCronJob,
  setCronValidationTestRegistry,
  slackConfig,
} from "./cron.validation.test-support.js";

// mock-isolation: No inference account in the routing fixture. Keep delivery resolution real.
vi.mock("../../cron/inference-binding.runtime.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../cron/inference-binding.runtime.js")>()),
  captureCronInferenceBinding: async () => undefined,
}));
const config = () => ({});
const invoke = createCronTestInvoker(cronHandlers, config);
it("rejects an unknown model before saving a scheduled job", async () => {
  const context = {
    ...createCronTestContext(undefined, config),
    loadGatewayModelCatalog: async () => [
      { provider: "local", id: "available", name: "Available" },
    ],
  };
  const { respond } = await invoke(
    "cron.add",
    agentTurnCronParams({
      payload: { kind: "agentTurn", message: "check", model: "local/unknown" },
      delivery: { mode: "none" },
    }),
    { context },
  );
  expect(respond).toHaveBeenCalledWith(
    false,
    undefined,
    expect.objectContaining({ message: expect.stringContaining("local/unknown") }),
  );
  expect(context.cron.add).not.toHaveBeenCalled();
});
it("rejects enabled announcements with no owner route before saving", async () => {
  setCronValidationTestRegistry();
  const { context, respond } = await createCronTestInvoker(cronHandlers, slackConfig)(
    "cron.add",
    agentTurnCronParams({ delivery: { mode: "announce", target: "owner", channel: "slack" } }),
  );
  expect(respond).toHaveBeenCalledWith(
    false,
    undefined,
    expect.objectContaining({ message: expect.stringMatching(/owner has no route/i) }),
  );
  expect(context.cron.add).not.toHaveBeenCalled();
});
it("accepts a listed model with a nested id", async () => {
  const context = {
    ...createCronTestContext(undefined, config),
    loadGatewayModelCatalog: async () => [
      { provider: "local", id: "group/available", name: "Available" },
    ],
  };
  await invoke(
    "cron.add",
    agentTurnCronParams({
      payload: { kind: "agentTurn", message: "check", model: "local/group/available" },
      delivery: { mode: "none" },
    }),
    { context },
  );
  expect(context.cron.add).toHaveBeenCalledOnce();
});

it("allows a disabled draft but refuses to enable it without an owner route", async () => {
  setCronValidationTestRegistry();
  const call = createCronTestInvoker(cronHandlers, slackConfig);
  const delivery = { mode: "announce", target: "owner", channel: "slack" } as const;
  const draft = await call("cron.add", agentTurnCronParams({ delivery, enabled: false }));
  expect(draft.context.cron.add).toHaveBeenCalledOnce();
  const { context, respond } = await call(
    "cron.update",
    { id: "cron-1", patch: { enabled: true } },
    { currentJob: createCronJob({ enabled: false, delivery }) },
  );
  expect(respond).toHaveBeenCalledWith(
    false,
    undefined,
    expect.objectContaining({ message: expect.stringMatching(/owner has no route/i) }),
  );
  expect(context.committedUpdates).toEqual([]);
});
