import { expect, it, vi } from "vitest";
import { mountShares } from "./shares-page.ts";
it("lists chat and library links, localizes the limit and confirms a single revocation", async () => {
  const items = ["chat:one", "vault:two"].map((source, i) => ({
    source,
    id: String(i),
    name: "Report " + i,
    url: "https://example.org/share/" + i,
    expiresAt: null,
    jobId: i ? "job" : null,
  }));
  const request = vi.fn(async () => ({ items: [...items], limit: 2 }));
  const host = { request, locale: "zh-CN", connection: { connected: true, canWrite: true } };
  const controller = new AbortController();
  const ctx = { host, signal: controller.signal, presented: true } as never;
  const root = document.createElement("div");
  document.body.append(root);
  const mounted = mountShares(root, ctx);
  await Promise.resolve();
  expect(root.textContent).toContain("已分享 2 个，最多 2 个");
  expect(root.textContent).toContain("资料库 · 定时更新");
  expect(root.textContent).toContain("对话");
  host.locale = "en-US";
  mounted?.update?.(ctx);
  await Promise.resolve();
  expect(root.textContent).toContain("2 shared · Maximum 2");
  expect(root.querySelector("input")?.value).toBe(items[0].url);
  root.querySelector<HTMLButtonElement>("article .nx-danger")!.click();
  expect(root.textContent).toContain("Revoke the link for “Report 0”");
  expect(request).toHaveBeenCalledTimes(2);
  root.querySelector<HTMLButtonElement>(".nx-dialog .nx-danger")!.click();
  await vi.waitFor(() => expect(root.querySelectorAll("article")).toHaveLength(1));
  expect(request).toHaveBeenLastCalledWith("nexus.shares.manage", { action: "revoke", id: "0" });
  expect(root.textContent).toContain("1 shared · Maximum 2");
  expect(root.textContent).toContain("Report 1");
  controller.abort();
  expect(root.textContent).toBe("");
  root.remove();
});
