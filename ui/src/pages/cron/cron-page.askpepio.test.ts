import { afterEach, expect, it, vi } from "vitest";
import * as dom from "./cron-assertions.test-support.ts";
import { cronListResponse, openJob, waitForCronPage } from "./cron-page.test-support.tsx";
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
