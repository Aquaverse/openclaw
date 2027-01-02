import { describe, expect, it, vi } from "vitest";
import {
  file,
  fixture,
  click,
  buttonByText,
  props,
  flush,
  setupFilesViewTests,
} from "./files-view.test-support.ts";
setupFilesViewTests();
describe("files content search", () => {
  it("omits extraction metadata and offers content search to a read-only connection too", async () => {
    const ready = {
      state: "ready",
      failureCode: null,
      failureMessage: null,
      attempts: 1,
      pages: 1,
      chars: 5,
      extractor: "text",
      updatedAt: 1,
    };
    const f = fixture({ extraction: { F1ABC: ready } }, props, false);
    await flush();
    expect(f.container.textContent).not.toContain("可搜索");
    expect(f.container.querySelector('button[data-nx-act="file-search"]')).not.toBeNull();
  });

  it("explains policy exclusions on the ordinary copy and in empty content search", async () => {
    const f = fixture(
      {
        files: [
          file({ displayName: "ordinary.txt" }),
          file({ id: "F2", displayName: "unrelated.txt" }),
        ],
        extraction: { F1ABC: { state: "skipped" } },
        search: {
          items: [],
          total: 0,
          mode: "fts",
          unindexed: { pending: 0, failed: 0, unsupported: 0 },
        },
      },
      props,
      false,
    );
    await flush();
    expect(f.container.querySelector('[data-nx-id="F1ABC"]')?.textContent).toContain(
      "正文搜索受限",
    );
    expect(f.container.querySelector('[data-nx-id="F2"]')?.textContent).not.toContain(
      "正文搜索受限",
    );
    click(f.container, 'button[data-nx-act="file-search"]');
    const dialog = f.dialog();
    dialog.querySelector("input")!.value = "amber-history-827";
    buttonByText(dialog, "搜索")!.click();
    await flush();
    expect(dialog.textContent).toContain("按文件名");
    expect(dialog.textContent).toContain("没有文件的内容匹配");
    expect(dialog.textContent).not.toContain("ordinary.txt");
    const input = dialog.querySelector("input")!;
    input.value = "   ";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await flush();
    expect(dialog.textContent).not.toContain("没有文件的内容匹配");
    expect(f.calls.filter((call) => call.method === "nexus.vault.search")).toHaveLength(1);
  });

  it("searches by content, shows files only, and warns about files that could not be searched", async () => {
    const f = fixture(
      {
        search: {
          items: [
            file({
              source: "task_output",
              displayName: "report---16b004b6-f864-40b5-9014-4420320c305b.md",
              folder: "Work",
            }),
          ],
          total: 1,
          mode: "fts",
          unindexed: { pending: 1, failed: 0, unsupported: 2 },
          extraction: {},
        },
      },
      props,
      false,
    );
    await flush();
    click(f.container, 'button[data-nx-act="file-search"]');
    const dialog = f.dialog();
    const input = dialog.querySelector("input") as HTMLInputElement;
    input.value = "  harbor contract ";
    (buttonByText(dialog, "搜索") as HTMLButtonElement).click();
    await flush();
    expect(f.calls.find((call) => call.method === "nexus.vault.search")?.params).toEqual({
      query: "harbor contract",
      limit: 50,
    });
    expect(dialog.textContent).toContain("Work/report.md");
    expect(dialog.textContent).toContain("找到 1 个文件");
    expect(dialog.textContent).toContain("另有 3 个文件暂时不能按内容搜索");
    for (const event of ["enter", "click"]) {
      input.value = "   ";
      if (event === "enter") {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      } else {
        buttonByText(dialog, "搜索")!.click();
      }
      await flush();
      expect(dialog.textContent).not.toContain("Work/report.md");
      expect(dialog.textContent).not.toContain("找到 1 个文件");
      input.value = "harbor contract";
      buttonByText(dialog, "搜索")!.click();
      await flush();
      expect(dialog.textContent).toContain("Work/report.md");
    }
    expect(f.writes()).toEqual([]);
  });

  it("prepares the selected file and shares only after confirmation", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { share, canShare: () => true });
    try {
      const f = fixture({ files: [file({ displayName: "report.txt" })] }, props);
      await flush();
      click(f.container, 'button[data-nx-act="file-open"]');
      buttonByText(f.container, "分享")!.click();
      await flush();
      expect(share).not.toHaveBeenCalled();
      buttonByText(f.dialog(), "选择分享对象")!.click();
      await flush();
      expect(share).toHaveBeenCalledWith({
        files: [expect.objectContaining({ name: "report.txt", size: 5 })],
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["标为敏感", "移入回收站"])("refreshes content matches after %s", async (action) => {
    const other = file({ id: "B", displayName: "keep.md" });
    const search = {
      items: [file({ displayName: "remove.md" }), other],
      mode: "fts",
      total: 2,
      unindexed: { pending: 0, failed: 0, unsupported: 0 },
    };
    const f = fixture({ search }, props);
    await flush();
    click(f.container, 'button[data-nx-act="file-search"]');
    const dialog = f.dialog();
    dialog.querySelector("input")!.value = "word";
    buttonByText(dialog, "搜索")!.click();
    await flush();
    expect(dialog.textContent).toContain("remove.md");
    buttonByText(dialog, "•••")!.click();
    search.items = [other];
    search.total = 1;
    buttonByText(f.container, action)!.click();
    if (action === "移入回收站") {
      buttonByText(f.container, action)!.click();
    }
    await flush();
    expect(dialog.textContent).not.toContain("remove.md");
    expect(dialog.textContent).toContain("keep.md");
    expect(f.calls.filter((c) => c.method === "nexus.vault.search")).toHaveLength(2);
  });
  it("identifies same-name copies through search, cancellation and trash confirmation", async () => {
    const items = ["Team/Reports", ""].map((folder, i) =>
      file({ id: "Copy" + i, displayName: "summary.txt", folder }),
    );
    const searchReply = {
      items,
      total: 2,
      mode: "fts",
      unindexed: { pending: 0, failed: 0, unsupported: 0 },
    };
    const f = fixture({ search: searchReply }, props);
    await flush();
    click(f.container, 'button[data-nx-act="file-search"]');
    const search = f.dialog();
    search.querySelector("input")!.value = "summary";
    buttonByText(search, "搜索")!.click();
    await flush();
    const buttons = search.querySelectorAll<HTMLButtonElement>(".nx-row button");
    expect(buttons).toHaveLength(2);
    for (const [index, path] of ["Team/Reports/summary.txt", "/summary.txt"].entries()) {
      const button = buttons[index]!;
      expect(button.getAttribute("aria-label")).toBe(path);
      button.click();
      buttonByText(f.container, "移入回收站")!.click();
      const confirm = Array.from(f.container.querySelectorAll<HTMLElement>(".nx-dialog")).at(-1)!;
      expect(confirm.querySelector(".nx-body")?.textContent).toContain("“" + path + "”");
      expect(f.writes()).toEqual([]);
      if (index === 1) {
        searchReply.items = items.slice(0, 1);
        searchReply.total = 1;
      }
      buttonByText(confirm, index === 0 ? "取消" : "移入回收站")!.click();
      await flush();
    }
    expect(f.writes()).toEqual([{ method: "nexus.vault.trash", params: { fileId: "Copy1" } }]);
    expect(search.isConnected).toBe(true);
    expect(search.textContent).toContain("找到 1 个文件");
    expect(search.querySelectorAll(".nx-row button")).toHaveLength(1);
    expect(search.querySelector(".nx-row button")?.getAttribute("aria-label")).toBe(
      "Team/Reports/summary.txt",
    );
  });

  it("offers the menu on search results outside the current page", async () => {
    const f = fixture(
      {
        search: {
          items: [file({ id: "F23", displayName: "other.md" })],
          mode: "fts",
          total: 1,
          unindexed: { pending: 0, failed: 0, unsupported: 0 },
        },
      },
      props,
    );
    await flush();
    click(f.container, 'button[data-nx-act="file-search"]');
    f.dialog().querySelector("input")!.value = "word";
    buttonByText(f.dialog(), "搜索")!.click();
    await flush();
    buttonByText(f.dialog(), "•••")!.click();
    buttonByText(f.container, "收藏")!.click();
    await flush();
    expect(f.writes()).toEqual([
      { method: "nexus.vault.pin", params: { fileId: "F23", favorite: true } },
    ]);
  });
});
