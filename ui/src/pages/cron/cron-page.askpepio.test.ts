import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { createSessionCapability } from "../../lib/sessions/index.ts";
import { sessionsResult } from "../../lib/sessions/session-capability.test-support.ts";
import { sessionRow } from "../../lib/sessions/session-fixtures.test-support.ts";
import { createTestGatewayClient } from "../../test-helpers/gateway-client.ts";
import { gatewayHelloForMethods } from "../../test-helpers/gateway-methods.ts";
import * as dom from "./cron-assertions.test-support.ts";
import {
  createContext,
  createGateway,
  createPage,
  cronListResponse,
  openJob,
  waitForCronPage,
} from "./cron-page.test-support.tsx";
import { cronRpc, mountCronPage } from "./cron-rpc.test-support.ts";
import { openCronMenu, scheduledJob } from "./view.test-support.ts";
import "./cron-page.tsx";

vi.mock("../../product-shell-policy.ts", async (importOriginal) => {
  const policy = await importOriginal<typeof import("../../product-shell-policy.ts")>();
  return { ...policy, productShellPolicy: policy.resolveProductShellPolicy("Ask Pepio") };
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("shows the creator or target project and labels schedules without a project name", async () => {
  const locale = i18n.getLocale();
  onTestFinished(() => i18n.setLocale(locale));
  await i18n.setLocale("zh-CN");
  const creator = "agent:main:creator";
  const target = "agent:main:inspection";
  const jobs = [
    scheduledJob("owned", { owner: { sessionKey: creator }, sessionTarget: `session:${target}` }),
    scheduledJob("named", { sessionTarget: `session:${target}` }),
    scheduledJob("routed", { sessionKey: target }),
    scheduledJob("standalone"),
    scheduledJob("hidden", { sessionKey: "agent:main:hidden" }),
  ];
  const request = cronRpc({
    "cron.list": () => cronListResponse(jobs),
    "projects.list": () => ({
      projects: [
        { id: "a", source: "registered", displayName: "Release checks", repoRoot: "/local/a" },
        { id: "b", source: "cloned", displayName: "离线告警测试", repoRoot: "/local/b" },
      ],
    }),
    "sessions.list": () => sessionsResult([sessionRow(target, { rowMode: "sidebar" })]),
    "sessions.describe": (params) => {
      const key = asOptionalRecord(params)?.key;
      if (typeof key !== "string") {
        throw new Error("Missing session key");
      }
      return {
        session: sessionRow(key, {
          displayName: "Conversation title",
          projectId: key === creator ? "a" : key === target ? "b" : "unavailable",
        }),
      };
    },
  });
  const gateway = createGateway(createTestGatewayClient(request), true);
  gateway.emitSnapshot({
    hello: gatewayHelloForMethods(["projects.list", "sessions.list", "sessions.describe"]),
  });
  const context = createContext(gateway);
  const sessions = createSessionCapability(gateway, context.agentSelection);
  await sessions.refresh({ agentId: "main", force: true });
  const page = createPage({ ...context, sessions }, { render: true });
  const card = (id: string) => page.querySelector(dom.testId("schedule-open-" + id))?.textContent;
  try {
    await waitForCronPage(() => expect(card("owned")).toContain("Release checks"));
    expect(card("owned")).not.toContain("离线告警测试");
    await waitForCronPage(() => expect(card("named")).toContain("离线告警测试"));
    expect(card("routed")).toContain("离线告警测试");
    expect(card("named")).not.toContain("独立任务");
    expect(card("standalone")).toContain("独立任务");
    await waitForCronPage(() => expect(card("hidden")).toContain("独立任务"));
    await i18n.setLocale("en");
    await waitForCronPage(() => expect(card("standalone")).toContain("Standalone task"));
    expect(card("named")).toContain("离线告警测试");
    expect(card("named")).not.toContain("Standalone task");
    expect(page.querySelectorAll(".schedule-project")).toHaveLength(3);
    expect(request.mock.calls.filter(([method]) => method === "projects.list")).toHaveLength(1);
    expect(
      request.mock.calls.filter(
        ([method, params]) =>
          method === "sessions.describe" && asOptionalRecord(params)?.key === target,
      ),
    ).toHaveLength(1);
    expect(page.textContent).not.toMatch(/Conversation title|unavailable|\/local\//u);
  } finally {
    page.remove();
    sessions.dispose();
  }
});

it("edits the original AskPepio automation from the detail menu without adding a copy", async () => {
  const job = scheduledJob("digest", { configRevision: "original", delivery: { mode: "none" } });
  const saved = { ...job, name: "Updated digest", configRevision: "updated" };
  const request = cronRpc({
    "cron.list": () => cronListResponse([job]),
    "cron.update": () => saved,
  });
  const { page } = mountCronPage(request);
  await openJob(page, job.id);
  const menu = ".cron-detail-actions .cron-job-menu";
  await dom.waitForElement(page, menu);
  await openCronMenu(page, menu);
  expect(
    [...page.querySelectorAll(`${menu} [data-value]`)].map((item) =>
      item.getAttribute("data-value"),
    ),
  ).toEqual(["edit", "remove"]);
  dom.click(page, `${menu} [data-value="edit"]`);
  await dom.waitForElement(page, "#cron-name");
  expect(page.querySelector<HTMLInputElement>("#cron-name")?.value).toBe(job.name);
  dom.fillInput(page, "#cron-name", saved.name);
  await page.settle();
  dom.click(page, dom.testId("cron-submit"));
  await waitForCronPage(() =>
    expect(request).toHaveBeenCalledWith(
      "cron.update",
      expect.objectContaining({
        id: job.id,
        expectedConfigRevision: job.configRevision,
        patch: expect.objectContaining({ name: saved.name }),
      }),
    ),
  );
  expect(request.mock.calls.some(([method]) => method === "cron.add")).toBe(false);
});
