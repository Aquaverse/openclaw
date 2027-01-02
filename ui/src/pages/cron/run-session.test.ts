import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { expect, it, vi } from "vitest";
import { createTestGatewayClient } from "../../test-helpers/gateway-client.ts";
import { gatewayHelloForMethods } from "../../test-helpers/gateway-methods.ts";
import { createContext, createGateway } from "./cron-page.test-support.tsx";
import { cronRpc, mountCronPage } from "./cron-rpc.test-support.ts";
import { resolveRunSession } from "./run-session.ts";
import { createCronViewRun, createCronViewJob, renderCronView } from "./view.test-support.ts";

const error =
  "The request took too long. Check the conversation for any completed work before trying again.";
const run = (id: string, ts: number) =>
  createCronViewRun({
    status: "error",
    ts,
    error,
    sessionKey: "agent:main:cron:job-1:run:" + id,
    sessionId: id,
  });
function setup() {
  const request = vi.fn(async (_method: string, params?: unknown) => {
    const entry = [run("first", 2), run("second", 1)].find(
      (item) => asOptionalRecord(params)?.key === item.sessionKey,
    );
    return { session: entry ? { key: entry.sessionKey, sessionId: entry.sessionId } : null };
  });
  const gateway = createGateway(createTestGatewayClient(request), true);
  gateway.emitSnapshot({ hello: gatewayHelloForMethods(["sessions.describe"]) });
  const context = createContext(gateway);
  return {
    request,
    context,
    gateway,
    resolve: (entry: ReturnType<typeof run>) => resolveRunSession(context, entry),
  };
}

it.each([false, true])(
  "checks exact retry sessions only on expansion, job history %s",
  async (job) => {
    const { request, context, resolve } = setup();
    const container = await renderCronView({
      activityOpen: true,
      detailTab: "history",
      editingJob: job ? createCronViewJob("job-1", { state: {} }) : null,
      runs: [run("first", 2), run("second", 1)],
      resolveRunSession: resolve,
    });
    expect(request).not.toHaveBeenCalled();
    const rows = container.querySelectorAll(".cron-run-entry");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      row.querySelector<HTMLButtonElement>(".cron-run-entry__header")?.click();
      const link = () => row.querySelector<HTMLButtonElement>(".cron-run-session");
      await vi.waitFor(() => expect(link()).not.toBeNull());
      link()?.click();
    }
    expect(request.mock.calls.map(([m]) => m)).toEqual(["sessions.describe", "sessions.describe"]);
    const targets = vi.mocked(context.navigate).mock.calls.map(([, options]) => options?.pathname);
    expect(targets).toHaveLength(2);
    expect(targets[0]).not.toBe(targets[1]);
  },
);
it("does not link missing, denied, stale or wrong-account sessions", async () => {
  const { resolve, request, context, gateway } = setup();
  expect(await resolve(createCronViewRun({ error, status: "error" }))).toBeUndefined();
  expect(await resolve({ ...run("first", 1), jobId: "different" })).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
  request.mockRejectedValueOnce(new Error("denied"));
  expect(await resolve(run("first", 1))).toBeUndefined();
  expect(await resolve(run("expired", 1))).toBeUndefined();
  const open = await resolve(run("first", 1));
  expect(open).toBeDefined();
  gateway.emitSnapshot({ phase: "stopped" });
  open?.();
  expect(context.navigate).not.toHaveBeenCalled();
});

it("resolves a deep-linked failure through the page and never runs the job", async () => {
  const entry = { ...run("first", 10), runId: "receipt" };
  const request = cronRpc({
    "cron.get": () => createCronViewJob(entry.jobId, { state: {} }),
    "cron.runs": () => ({ entries: [entry], total: 1, offset: 0, hasMore: false }),
    "sessions.describe": () => ({ session: { key: entry.sessionKey, sessionId: entry.sessionId } }),
  });
  const { gateway, context, page } = mountCronPage(request);
  try {
    gateway.emitSnapshot({
      hello: gatewayHelloForMethods(["cron.list", "cron.get", "cron.runs", "sessions.describe"]),
    });
    page.routeSearch = "?job=job-1&run=receipt";
    const button = () => page.querySelector<HTMLButtonElement>(".cron-run-session");
    await vi.waitFor(() => expect(button()).not.toBeNull());
    button()?.click();
    expect(context.navigate).toHaveBeenCalledWith(
      "chat",
      expect.objectContaining({ pathname: expect.stringContaining("first") }),
    );
    expect(request.mock.calls.some(([method]) => method === "cron.run")).toBe(false);
  } finally {
    page.remove();
  }
});

it("opens the recorded dashboard only while its exact session and account still match", async () => {
  const { request, resolve, context, gateway } = setup();
  const entry = { ...run("first", 1), sessionKey: "agent:main:dashboard:weekly" };
  const row = { key: entry.sessionKey, sessionId: "first" };
  request.mockResolvedValueOnce({ session: row });
  const open = await resolve(entry);
  expect(open).toBeDefined();
  open?.();
  expect(context.navigate).toHaveBeenCalledOnce();
  request.mockResolvedValueOnce({ session: { ...row, sessionId: "reset" } });
  expect(await resolve(entry)).toBeUndefined();
  gateway.emitSnapshot({ phase: "stopped" });
  open?.();
  expect(context.navigate).toHaveBeenCalledOnce();
});
