import { expect, it, vi } from "vitest";
import { mountChatShares } from "./share-status.ts";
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

it("discards late results when changing chats and removes expired links", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  try {
    const root = document.createElement("div");
    const pending = Promise.withResolvers<unknown>();
    const host = {
      request: vi
        .fn()
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValue({
          items: [{ name: "B.txt", expiresAt: new Date(Date.now() + 500).toISOString() }],
        }),
      connection: { connected: true, canWrite: true },
      locale: "en",
      subscribe: () => () => {},
      onEvent: () => () => {},
      navigation: { openPage: vi.fn() },
    };
    const context = (sessionKey: string) =>
      ({ host, props: { sessionKey }, signal: controller.signal, presented: true }) as never;
    const mounted = mountChatShares(root, context("A"));
    window.dispatchEvent(new Event("focus"));
    expect(host.request).toHaveBeenCalledTimes(1);
    mounted?.update?.(context("B"));
    pending.resolve({ items: [{ name: "A.txt" }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(root.textContent).toContain("Shared · 1 · B.txt");
    expect(root.textContent).not.toContain("A.txt");
    host.request.mockRejectedValueOnce(new Error("network"));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(root.textContent).toContain("Shared · 1 · B.txt");
    root.querySelector<HTMLButtonElement>("details > button")?.click();
    expect(host.navigation.openPage).toHaveBeenCalledWith({ id: "nexus-shares" });
    host.request.mockRejectedValueOnce(new Error("Sign in to manage shares"));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(root.textContent).toBe("");
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(root.textContent).toContain("B.txt");
    await vi.advanceTimersByTimeAsync(500);
    expect(root.textContent).toBe("");
  } finally {
    controller.abort();
    vi.useRealTimers();
  }
});
