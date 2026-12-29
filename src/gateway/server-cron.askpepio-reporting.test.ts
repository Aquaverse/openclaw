import "../test-utils/prepare-compiled-subprocesses.js";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import type { CliDeps } from "../cli/deps.types.js";
import { setRuntimeConfigSnapshot } from "../config/runtime-snapshot.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { resolveDefaultCronStorePath } from "../cron/store/paths.js";
import { createTestGatewayScheduler } from "../test-utils/gateway-scheduler-clock.js";
import { withOpenClawTestState } from "../test-utils/openclaw-test-state.js";
import type { GatewayRequestContext } from "./server-methods/types.js";

it("reports from the real Gateway scheduler with no desktop process and retires a revoked binding", async () => {
  const accounts = "https://accounts.example.test";
  const endpoint = "https://models.invalid/v1";
  await withOpenClawTestState(
    {
      label: "gateway-reports",
      env: {
        OPENCLAW_SKIP_CRON: "0",
        ASK_PEPIO_ACCOUNTS_BASE_URL: accounts,
        OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL: endpoint,
        ASKPEPIO_DEV_WEB_MANAGED: "1",
        OPENCLAW_PROFILE: "test",
      },
    },
    async (state) => {
      const device = randomUUID();
      const instance = randomUUID();
      const proof = "f".repeat(64);
      const owner = [
        randomUUID(),
        "a".repeat(64),
        "owner@example.org",
        accounts,
        ...["b", "c", "d"].map((x) => x.repeat(64)),
        "",
      ];
      const file = state.statePath("desktop-account", "browser-owner");
      await mkdir(state.statePath("desktop-account"), { recursive: true });
      await writeFile(state.statePath("desktop-account", "device-id"), device);
      const publish = async (fields: string[]) => {
        await writeFile(file + ".tmp", fields.join("\n"));
        await rename(file + ".tmp", file);
      };
      await publish(owner);
      const account = await import("../askpepio/browser-login.js");
      expect(account.requiresAskPepioLogin()).toBe(true);
      expect(account.activeWorkspaceModelEndpoint()).toBe(endpoint);
      const cfg: OpenClawConfig = {
        session: { mainKey: "main" },
        cron: { enabled: true },
        agents: {
          defaults: { model: { primary: "fixture/model" }, systemAgent: { agentId: "main" } },
          entries: { main: {} },
        },
        models: {
          providers: { fixture: { baseUrl: endpoint, apiKey: "fixture:manual", models: [] } },
        },
      };
      await state.writeAuthProfiles({
        version: 1,
        profiles: {
          "fixture:manual": { type: "api_key", provider: "fixture", key: "private-model-key" },
        },
      });
      const requests: { path: string; auth: string | null; data: string }[] = [];
      const receipt = "1".repeat(64);
      let revoked = false;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: URL, init: RequestInit) => {
          requests.push({
            path: url.pathname,
            auth: new Headers(init.headers).get("authorization"),
            data: String(init.body),
          });
          return Response.json(
            revoked ? { state: "revoked", logout_receipt: receipt } : { state: "active" },
          );
        }),
      );
      const { createLazyGatewayCronState } = await import("./server-cron-lazy.js");
      const storePath = resolveDefaultCronStorePath(process.env);
      setRuntimeConfigSnapshot(cfg);
      const gateway = createLazyGatewayCronState({
        storePath,
        scheduler: createTestGatewayScheduler(),
        cfg,
        deps: {} as CliDeps,
        broadcast: () => {},
        resolveGatewayContext: () => context,
      });
      const context = {
        cron: gateway.cron,
        cronStorePath: storePath,
        getRuntimeConfig: () => cfg,
      } as GatewayRequestContext;
      const reports = (route: string) =>
        requests.filter((r) => r.path === "/v1/instances/" + route);
      const latestPlans = () => JSON.parse(reports("alert-schedules").at(-1)?.data ?? "{}").plans;
      try {
        await gateway.cron.start();
        expect(requests).toHaveLength(0);
        const binding = [...owner, proof, instance, "zh-CN"];
        const wrongOrigin = binding.with(3, "https://other.example.test");
        await publish(wrongOrigin);
        await vi.waitFor(() =>
          expect(account.workspaceCatalogSession()?.owner.accountOrigin).toBe(wrongOrigin[3]),
        );
        expect(requests).toHaveLength(0);
        await publish(binding);
        await vi.waitFor(() =>
          expect(account.workspaceCatalogSession()?.owner.accountOrigin).toBe(accounts),
        );
        await vi.waitFor(() => expect(reports("heartbeat")).toHaveLength(1));
        await vi.waitFor(() => expect(latestPlans()).toEqual([]), { timeout: 8000 });
        const job = await gateway.cron.add({
          name: "private-prompt",
          displayName: "每日巡检",
          enabled: true,
          agentId: "main",
          schedule: { kind: "every", everyMs: 60000 },
          sessionTarget: "isolated",
          delivery: { mode: "none" },
          wakeMode: "next-heartbeat",
          payload: {
            kind: "command",
            argv: [process.execPath, "-e", "console.log('private-command')"],
          },
        });
        await vi.waitFor(() =>
          expect(latestPlans()).toMatchObject([
            { id: job.id, name: "每日巡检", kind: "every", every_ms: 60000 },
          ]),
        );
        const beforeRestart = reports("alert-schedules").length;
        expect(reports("heartbeat")).toHaveLength(1);
        gateway.cron.stop();
        await gateway.cron.start();
        await gateway.cron.start();
        await vi.waitFor(
          () => expect(reports("alert-schedules").length).toBeGreaterThan(beforeRestart),
          { timeout: 5000 },
        );
        expect(latestPlans()).toMatchObject([{ id: job.id, name: "每日巡检" }]);
        await gateway.cron.run(job.id, "force");
        await vi.waitFor(() => expect(reports("task-runs").length).toBeGreaterThanOrEqual(2));
        const runs = reports("task-runs").flatMap(({ data }) => JSON.parse(data).runs);
        expect(runs[0]).toMatchObject({ status: "running" });
        expect(runs[1], gateway.cron.getJob(job.id)?.state.lastError).toMatchObject({
          run_id: runs[0].run_id,
          status: "ok",
        });
        await gateway.cron.remove(job.id);
        await vi.waitFor(() => expect(latestPlans()).toEqual([]));
        expect(reports("heartbeat")).toHaveLength(2);
        for (const { data, auth } of requests) {
          expect(auth).toBe("Instance " + instance + ":" + proof);
          expect(data).toContain(device);
          expect(data).not.toContain("private-");
        }
        revoked = true;
        await publish([...owner, "9".repeat(64), instance, "zh-CN"]);
        await vi.waitFor(() => expect(reports("logout-ack")).toHaveLength(1));
        expect(await readFile(state.statePath("desktop-account", "sign-in-required"), "utf8")).toBe(
          endpoint,
        );
        expect(reports("logout-ack").at(0)?.auth).toBeNull();
        expect(JSON.parse(reports("logout-ack").at(0)?.data ?? "{}")).toEqual({
          device_id: device,
          receipt,
        });
      } finally {
        await gateway.cron.stopAndDrain?.();
        vi.unstubAllGlobals();
      }
    },
  );
}, 45000);
