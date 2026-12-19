import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { file, fixture, disposers } from "./files-view.test-support.ts";
import { toBase64 } from "./files-view.ts";
const flush = async () => {
  for (let index = 0; index < 12; index += 1) {
    await Promise.resolve();
  }
};
const click = (root: ParentNode, selector: string) => {
  const el = root.querySelector<HTMLElement>(selector);
  if (!el) {
    throw new Error(`no element for ${selector}`);
  }
  el.click();
};
const buttonByText = (root: ParentNode, text: string) =>
  Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => b.textContent === text,
  );
const props = { view: "files", file: "F1ABC" };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const dispose of disposers.splice(0)) {
    dispose();
  }
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("files tab", () => {
  it("shows the tab only when the gateway serves the vault", async () => {
    const served = fixture({}, { view: "tasks" });
    await flush();
    expect([...served.container.querySelectorAll("nav a")].map((a) => a.textContent)).toContain(
      "文件",
    );
    const without = fixture({ vault: false }, { view: "tasks" });
    await flush();
    expect(
      [...without.container.querySelectorAll("nav a")].map((a) => a.textContent),
    ).not.toContain("文件");
  });

  it("renders the list with the tab parameters and never turns a name into markup", async () => {
    const f = fixture({}, { view: "files", tab: "trash" });
    await flush();
    const list = f.calls.find((call) => call.method === "nexus.vault.list");
    expect(list?.params).toEqual({ limit: 20, offset: 0, pinnedFirst: true, state: "trashed" });
    expect(f.container.querySelector("main b, table b")).toBeNull();
    expect(f.container.textContent).toContain("<b>notes</b>.txt");
  });

  it("offers upload and import only to a writable connection", async () => {
    const ro = fixture({}, props, false);
    await flush();
    expect(ro.container.querySelector('button[data-nx-act="file-new"]')).toBeNull();
    const rw = fixture({}, props, true);
    await flush();
    expect(rw.container.querySelector('button[data-nx-act="file-new"]')).not.toBeNull();
    expect(rw.container.querySelector('button[data-nx-act="file-import"]')).not.toBeNull();
  });

  it("imports from a path and shows the refusal reason", async () => {
    const f = fixture({}, props);
    await flush();
    click(f.container, 'button[data-nx-act="file-import"]');
    const dialog = f.dialog();
    const input = dialog.querySelector("input") as HTMLInputElement;
    const send = buttonByText(dialog, "导入") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    input.value = "~/Downloads/invoice.pdf";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(send.disabled).toBe(false);
    send.click();
    await flush();
    expect(f.writes()).toEqual([
      { method: "nexus.vault.importPath", params: { path: "~/Downloads/invoice.pdf" } },
    ]);
    expect(f.container.querySelector(".nx-notice")?.textContent).toContain("已导入 invoice.pdf");

    const refused = fixture({ fail: { "nexus.vault.importPath": "boom" } }, props);
    await flush();
    click(refused.container, 'button[data-nx-act="file-import"]');
    const box = refused.dialog().querySelector("input") as HTMLInputElement;
    box.value = "/etc/passwd";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    (buttonByText(refused.dialog(), "导入") as HTMLButtonElement).click();
    await flush();
    expect(refused.dialog().textContent).toContain("导入被拒绝：outside_root");
  });

  it("keeps the pressed action mounted when WebKit would focus the surrounding panel", async () => {
    const f = fixture({}, props);
    await flush();
    f.container.tabIndex = -1;
    click(f.container, 'button[data-nx-act="file-open"]');
    const rename = buttonByText(f.container, "重命名")!;
    rename.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
    if (rename.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))) {
      f.container.focus();
    }
    expect(rename.isConnected).toBe(true);
    rename.click();
    expect(f.dialog().querySelector("input")).toBeTruthy();
  });

  it("shows the original attachment name without renaming the stored file", async () => {
    const stored = "会议.纪要---16b004b6-f864-40b5-9014-4420320c305b.md";
    const f = fixture({ files: [file({ source: "chat", displayName: stored })] }, props);
    await flush();
    expect(f.container.querySelector(".nx-wtt")?.textContent).toBe("会议.纪要.md");
    click(f.container, 'button[data-nx-act="file-open"]');
    buttonByText(f.container, "重命名")!.click();
    expect(f.dialog().querySelector("input")?.value).toBe("会议.纪要.md");
    expect(buttonByText(f.dialog(), "重命名")!.disabled).toBe(true);
    expect(f.writes()).toEqual([]);
  });

  it("shows progress, waits for approval and displays the published URL", async () => {
    const url = "https://accounts.example.org/share/test";
    const share = vi.fn((action: unknown) =>
      action === "status" ? { available: true } : { available: true, item: { id: "s", url } },
    );
    const stored = "report---16b004b6-f864-40b5-9014-4420320c305b.pdf";
    const f = fixture({ share, files: [file({ source: "chat", displayName: stored })] }, props);
    await flush();
    click(f.container, 'button[data-nx-act="file-open"]');
    buttonByText(f.container, "分享")!.click();
    expect(f.dialog()?.textContent).toContain("正在查询");
    await flush();
    expect(share.mock.calls).toEqual([["status"]]);
    expect(f.dialog().textContent).toContain("report.pdf");
    buttonByText(f.dialog(), "创建公开链接")!.click();
    await flush();
    expect(share.mock.calls).toEqual([["status"], ["publish"]]);
    expect(
      f.calls.find((c) => c.method === "nexus.vault.share" && c.params?.action === "publish")
        ?.params,
    ).toMatchObject({ fileId: "F1ABC", name: stored, contentHash: "sha256:abc" });
    expect(f.dialog().querySelector("input")?.value).toBe(url);
  });

  it("does not reopen a dismissed share lookup on a pinned file", async () => {
    const f = fixture(
      { files: [file({ pinnedAt: 123 })], share: () => ({ available: true }) },
      props,
    );
    await flush();
    expect(f.container.querySelector(".nx-wrow")?.textContent).toContain("置顶");
    click(f.container, 'button[data-nx-act="file-open"]');
    buttonByText(f.container, "分享")!.click();
    buttonByText(f.dialog(), "关闭")!.click();
    await flush();
    expect(f.dialog()).toBeNull();
  });

  it("opens supported file actions, without reading details or file bytes", async () => {
    const f = fixture({}, props);
    await flush();
    click(f.container, 'button[data-nx-act="file-open"]');
    expect(
      [...f.container.querySelectorAll(".nx-file-menu button")].map((b) => b.textContent),
    ).toEqual(["分享", "重命名", "下载", "移动", "置顶", "收藏", "标为敏感", "移入回收站"]);
    expect(f.container.textContent).not.toMatch(/sha256|F1ABC|引用码|内容哈希/);
    expect(
      f.calls.filter((c) => /\.(get|read|versions|links|text|forFile)$/.test(c.method)),
    ).toEqual([]);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(f.container.querySelector(".nx-file-menu")).toBeNull();
  });
  it.each([
    ["重命名", "rename", "displayName", "report.txt"],
    ["移动", "move", "folder", "Work"],
  ])("saves only %s", async (label, method, key, value) => {
    const f = fixture({}, props);
    await flush();
    click(f.container, 'button[data-nx-act="file-open"]');
    buttonByText(f.container, label)!.click();
    const input = f.dialog().querySelector("input")!;
    expect(buttonByText(f.dialog(), label)!.disabled).toBe(true);
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    buttonByText(f.dialog(), label)!.click();
    await flush();
    expect(f.writes()).toEqual([
      { method: "nexus.vault." + method, params: { fileId: "F1ABC", [key]: value } },
    ]);
  });
  it.each([
    ["vault", "trash"],
    ["inbox", "discard"],
  ])("confirms soft deletion of %s files", async (collection, method) => {
    const f = fixture({ files: [file({ collection })] }, props);
    await flush();
    click(f.container, 'button[data-nx-act="file-open"]');
    buttonByText(f.container, "移入回收站")!.click();
    expect(f.writes()).toEqual([]);
    buttonByText(f.dialog(), "移入回收站")!.click();
    await flush();
    expect(f.writes()).toEqual([{ method: "nexus.vault." + method, params: { fileId: "F1ABC" } }]);
  });

  it("moves an inbox file to the library in one request", async () => {
    const f = fixture(
      { files: [file({ collection: "inbox" })] },
      { view: "files", tab: "inbox", file: "F1ABC" },
    );
    await flush();
    click(f.container, 'button[data-nx-act="file-open"]');
    await flush();
    buttonByText(f.container, "移动")!.click();
    buttonByText(f.dialog(), "移动")!.click();
    await flush();
    expect(f.writes()).toEqual([
      { method: "nexus.vault.keep", params: { fileId: "F1ABC", folder: "Taxes" } },
    ]);
  });

  it("purges only after the acknowledgement and repeats the file id", async () => {
    const f = fixture(
      { files: [file({ state: "trashed" })] },
      { view: "files", tab: "trash", file: "F1ABC" },
    );
    await flush();
    click(f.container, 'button[data-nx-act="file-open"]');
    await flush();
    buttonByText(f.container, "永久清除")!.click();
    const dialog = f.dialog();
    const purge = buttonByText(dialog, "永久清除") as HTMLButtonElement;
    expect(purge.disabled).toBe(true);
    const box = dialog.querySelector('input[type="checkbox"]') as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    expect(purge.disabled).toBe(false);
    purge.click();
    await flush();
    expect(f.writes()).toEqual([
      { method: "nexus.vault.purge", params: { fileId: "F1ABC", confirmFileId: "F1ABC" } },
    ]);
  });

  it("offers only sharing and downloading to a read-only connection", async () => {
    const f = fixture({}, props, false, "en");
    await flush();
    click(f.container, 'button[data-nx-act="file-open"]');
    expect(f.container.querySelector(".nx-file-menu")?.textContent).toBe("ShareDownload");
    buttonByText(f.container, "Share")!.click();
    expect(f.dialog().textContent).toContain("Download the file");
    click(f.dialog(), ".nx-x");
    expect(f.dialog()).toBeNull();
    expect(f.writes()).toEqual([]);
  });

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

  it("asks for the page, page size and name filter in the route and pages the list", async () => {
    const f = fixture(
      { list: () => ({ items: [file()], total: 130 }) },
      { view: "files", qname: "tax", page: "2", size: "50" },
      true,
      "en",
    );
    await flush();
    const list = f.calls.find((call) => call.method === "nexus.vault.list");
    expect(list?.params).toEqual({
      limit: 50,
      offset: 50,
      pinnedFirst: true,
      state: "active",
      nameContains: "tax",
    });
    expect(f.container.textContent).toContain("130 files");
    expect(f.container.querySelector(".nx-wfoot .cur")?.textContent).toContain("2 / 3");
    const next = [...f.container.querySelectorAll<HTMLAnchorElement>(".nx-wfoot a")].find(
      (a) => a.textContent === "Next ›",
    );
    expect(next).toBeDefined();
    next?.click();
    await flush();
    // A page turn inside the library is a page state: the list is read again with the next offset, the host URL is kept.
    const offsets = f.calls
      .filter((call) => call.method === "nexus.vault.list")
      .map((call) => call.params?.offset);
    expect(offsets.at(-1)).toBe(100);
  });

  it("sends the filters from the route to the list and shows them in the controls", async () => {
    const f = fixture(
      {},
      { view: "files", qkind: "image", qfav: "1", qsens: "normal", qname: "x" },
      true,
      "en",
    );
    await flush();
    const list = f.calls.find((call) => call.method === "nexus.vault.list");
    expect(list?.params).toMatchObject({
      nameContains: "x",
      kind: "image",
      favorite: true,
      sensitivity: "normal",
    });
    expect(f.container.querySelector<HTMLSelectElement>("[name=qkind]")?.value).toBe("image");
    expect(
      [...f.container.querySelectorAll(".nx-filebar [role=switch][aria-checked=true]")].map((el) =>
        el.getAttribute("value"),
      ),
    ).toEqual(["1", "normal"]);
  });

  it("lands on the last page that still has rows when the requested page is gone", async () => {
    const f = fixture(
      {
        list: (params) =>
          (params?.offset as number) >= 40
            ? { items: [], total: 45 }
            : { items: [file()], total: 45 },
      },
      { view: "files", page: "5" },
    );
    await flush();
    const offsets = f.calls
      .filter((call) => call.method === "nexus.vault.list")
      .map((call) => call.params?.offset);
    expect(offsets).toEqual([80, 40]);
  });

  it("puts the name search between the buttons and the tabs and applies it from the first page", async () => {
    const f = fixture({}, { view: "files", page: "3" }, true, "en");
    await flush();
    const slot = f.container.querySelector(".nx-filebar-slot") as HTMLElement;
    const input = slot.querySelector<HTMLInputElement>('input[name="qname"]');
    expect(input).not.toBeNull();
    // Row order: buttons, search row, tabs.
    const html = f.container.querySelector("main")?.innerHTML ?? "";
    expect(html.indexOf('data-nx-act="file-new"')).toBeLessThan(html.indexOf("nx-filebar-slot"));
    expect(html.indexOf("nx-filebar-slot")).toBeLessThan(html.indexOf("nx-seg"));
    expect(html.indexOf("nx-seg")).toBeLessThan(html.indexOf("nx-file-note-slot"));
    (input as HTMLInputElement).value = "  invoice ";
    (slot.querySelector('select[name="size"]') as HTMLSelectElement).value = "100";
    slot.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(f.calls.findLast((c) => c.method === "nexus.vault.list")?.params).toMatchObject({
      nameContains: "invoice",
      limit: 100,
    });
    // The kind, favorite and sensitivity filters travel with the name and the page size. The in-place reload re-mounts
    // the form, so the controls are looked up again instead of keeping the nodes of the previous page.
    const latest = () => f.calls.findLast((c) => c.method === "nexus.vault.list")?.params;
    const toggle = async (value: string) => {
      f.container
        .querySelector<HTMLButtonElement>(`.nx-filebar [role=switch][value="${value}"]`)
        ?.click();
      await flush();
    };
    const kind = f.container.querySelector<HTMLSelectElement>('select[name="qkind"]')!;
    kind.value = "pdf";
    kind.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(latest()?.kind).toBe("pdf");
    await toggle("1");
    expect(latest()?.favorite).toBe(true);
    await toggle("normal");
    expect(latest()?.sensitivity).toBe("normal");
    await toggle("sensitive");
    expect(f.calls.findLast((c) => c.method === "nexus.vault.list")?.params).toMatchObject({
      nameContains: "invoice",
      kind: "pdf",
      favorite: true,
      sensitivity: "sensitive",
      limit: 100,
    });
    await toggle("sensitive");
    expect(latest()?.sensitivity).toBeUndefined();
    const size = f.container.querySelector<HTMLSelectElement>('.nx-filebar select[name="size"]')!;
    size.value = "50";
    size.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(latest()?.limit).toBe(50);
    // Every reload re-mounts the form; look it up in the document each time instead of holding a stale node.
    const currentSlot = () => f.container.querySelector(".nx-filebar-slot") as HTMLElement;
    expect(
      [...(currentSlot().querySelector('select[name="qkind"]') as HTMLSelectElement).options].map(
        (o) => o.text,
      ),
    ).toEqual(["All types", "Text", "Images", "PDF", "Office documents", "Other"]);
    // Reset clears the filter, keeps the tab.
    (
      Array.from(currentSlot().querySelectorAll("button")).find(
        (b) => b.textContent === "Reset",
      ) as HTMLButtonElement
    ).click();
    await flush();
    expect(f.calls.findLast((c) => c.method === "nexus.vault.list")?.params).toEqual({
      limit: 20,
      offset: 0,
      pinnedFirst: true,
      state: "active",
    });
  });

  it.each([
    ["置顶", {}, "pin", { pinned: true }],
    ["取消置顶", { pinnedAt: 123 }, "pin", { pinned: false }],
    ["标为敏感", {}, "setSensitivity", { sensitivity: "sensitive" }],
    ["标为普通", { sensitivity: "sensitive" }, "setSensitivity", { sensitivity: "normal" }],
  ] as const)("applies %s only to the selected file", async (label, state, method, change) => {
    const f = fixture({ files: [file(state)] }, props);
    await flush();
    click(f.container, 'button[data-nx-act="file-open"]');
    buttonByText(f.container, label)!.click();
    await flush();
    expect(f.writes()).toEqual([
      { method: "nexus.vault." + method, params: { fileId: "F1ABC", ...change } },
    ]);
  });

  it("marks a file as favorite and takes the mark back, for active files only", async () => {
    const plain = fixture({}, props);
    await flush();
    click(plain.container, 'button[data-nx-act="file-open"]');
    await flush();
    (buttonByText(plain.container, "收藏") as HTMLButtonElement).click();
    await flush();
    expect(plain.writes()).toEqual([
      { method: "nexus.vault.pin", params: { fileId: "F1ABC", favorite: true } },
    ]);
    const marked = fixture({ files: [file({ favorite: true })] }, props);
    await flush();
    click(marked.container, 'button[data-nx-act="file-open"]');
    await flush();
    expect(buttonByText(marked.container, "收藏")).toBeUndefined();
    (buttonByText(marked.container, "取消收藏") as HTMLButtonElement).click();
    await flush();
    expect(marked.writes()).toEqual([
      { method: "nexus.vault.pin", params: { fileId: "F1ABC", favorite: false } },
    ]);
    const trashed = fixture(
      { files: [file({ state: "trashed" })] },
      { view: "files", tab: "trash", file: "F1ABC" },
    );
    await flush();
    click(trashed.container, 'button[data-nx-act="file-open"]');
    await flush();
    expect(buttonByText(trashed.container, "收藏")).toBeUndefined();
    buttonByText(trashed.container, "恢复")!.click();
    await flush();
    expect(trashed.writes()).toEqual([
      { method: "nexus.vault.restore", params: { fileId: "F1ABC" } },
    ]);
  });

  describe("downloads", () => {
    const saved: Array<{ name: string; size: number }> = [];
    let blobs: Blob[] = [];
    beforeEach(() => {
      saved.length = 0;
      blobs = [];
      Object.assign(URL, {
        createObjectURL: (blob: Blob) => {
          blobs.push(blob);
          return "blob:test";
        },
        revokeObjectURL: () => {},
      });
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        saved.push({ name: this.download, size: blobs.at(-1)?.size ?? -1 });
      });
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("downloads from the list without reloading, under a safe name, even on a read-only connection", async () => {
      const f = fixture({}, props, false);
      await flush();
      const listCalls = () => f.calls.filter((call) => call.method === "nexus.vault.list").length;
      const before = listCalls();
      click(f.container, 'button[data-nx-act="file-open"]');
      buttonByText(f.container, "下载")!.click();
      await flush();
      await flush();
      expect(saved).toEqual([{ name: "_b_notes__b_.txt", size: 5 }]);
      expect(f.container.querySelector(".nx-notice")?.textContent).toContain("已下载");
      expect(f.container.querySelector(".nx-notice")?.textContent).toContain("_b_notes__b_.txt");
      expect(f.calls.find((call) => call.method === "nexus.vault.read")?.params).toEqual({
        fileId: "F1ABC",
        offset: 0,
        length: 1024 * 1024,
      });
      expect(listCalls()).toBe(before);
    });

    it("downloads from the menu and closes it", async () => {
      const f = fixture({}, props);
      await flush();
      click(f.container, 'button[data-nx-act="file-open"]');
      await flush();
      const button = Array.from(
        f.container.querySelectorAll<HTMLButtonElement>(".nx-file-menu button"),
      ).find((b) => b.textContent === "下载") as HTMLButtonElement;
      button.click();
      await flush();
      await flush();
      expect(saved).toHaveLength(1);
      expect(f.container.textContent).toContain("已下载");
      expect(f.container.querySelector(".nx-file-menu")).toBeNull();
      expect(button.disabled).toBe(false);
    });

    it("saves nothing when the bytes do not match the recorded hash", async () => {
      // The SHA-256 check runs on the platform's crypto, a macrotask the fake timers never advance.
      vi.useRealTimers();
      vi.stubGlobal("crypto", webcrypto);
      const f = fixture(
        {
          read: () => ({
            dataBase64: toBase64(new TextEncoder().encode("hello")),
            size: 5,
            eof: true,
            contentHash: "0".repeat(64),
          }),
        },
        props,
      );
      await flush();
      click(f.container, 'button[data-nx-act="file-open"]');
      buttonByText(f.container, "下载")!.click();
      expect(saved).toEqual([]);
      // The verdict arrives when the platform's crypto finishes; wait for it instead of guessing the tick count.
      let notice = f.container.querySelector(".nx-notice") as HTMLElement | null;
      for (let round = 0; round < 100 && !notice?.className.includes("error"); round += 1) {
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
        notice = f.container.querySelector(".nx-notice") as HTMLElement | null;
      }
      expect(notice?.className).toContain("error");
      expect(notice?.textContent).toContain("完整性校验失败");
    });

    it("offers no download for a damaged file", async () => {
      const f = fixture(
        { files: [file({ state: "damaged" })] },
        { view: "files", tab: "damaged", file: "F1ABC" },
      );
      await flush();
      expect(f.container.querySelector('button[data-nx-act="file-download"]')).toBeNull();
      click(f.container, 'button[data-nx-act="file-open"]');
      await flush();
      expect(
        Array.from(f.container.querySelectorAll(".nx-file-menu button")).some(
          (b) => b.textContent === "下载",
        ),
      ).toBe(false);
    });

    it("lists the versions, shows the latest by default and opens the history on request", async () => {
      const versions = [
        {
          seq: 2,
          objectId: "O2",
          size: 7,
          mime: "application/octet-stream",
          contentHash: "b".repeat(64),
          createdAt: 1_700_000_200_000,
          current: true,
        },
        {
          seq: 1,
          objectId: "O1",
          size: 5,
          mime: "text/plain",
          contentHash: "a".repeat(64),
          createdAt: 1_700_000_000_000,
          current: false,
        },
      ];
      const f = fixture({ files: [file({ versionCount: 2 })], versions }, props);
      await flush();
      await f.versions();
      await flush();
      const detail = f.section;
      expect(detail.textContent).toContain("版本 2");
      expect(detail.textContent).not.toContain("版本 1");
      (buttonByText(detail, "更多版本（2）") as HTMLButtonElement).click();
      await flush();
      expect(f.container.querySelectorAll(".nx-dialog")).toHaveLength(1);
      const history = f.dialog();
      expect(history.querySelector(".nx-title")?.textContent).toBe("文件 F1ABC 的版本");
      expect(history.textContent).toContain("版本 2 (当前)");
      expect(history.textContent).toContain("TXT · 文本");
      expect(history.textContent).not.toContain("application/octet-stream");
      expect(history.textContent).toContain("版本 1");
      // No digest even after expanding a version.
      const visible = Array.from(history.querySelectorAll<HTMLElement>(".nx-row"))
        .filter((row) => row.hidden !== true && row.closest("[hidden]") === null)
        .map((row) => row.textContent ?? "")
        .join("\n");
      expect(visible).not.toContain("a".repeat(64));
      Array.from(history.querySelectorAll<HTMLButtonElement>("button"))
        .filter((b) => b.textContent === "详情")[1]!
        .click();
      expect(history.textContent).not.toContain("a".repeat(64));
      // The older version downloads by its number and keeps it in the name.
      Array.from(history.querySelectorAll<HTMLButtonElement>("button"))
        .filter((b) => b.textContent === "下载")[1]!
        .click();
      await flush();
      await flush();
      const reads = f.calls.filter((call) => call.method === "nexus.vault.read");
      expect(reads.at(-1)?.params).toEqual({
        fileId: "F1ABC",
        offset: 0,
        length: 1024 * 1024,
        version: 1,
      });
      expect(saved.at(-1)?.name).toBe("_b_notes__b_-v1.txt");
      // Back to the file.
      (buttonByText(history, "返回文件详情") as HTMLButtonElement).click();
      await flush();
      vi.advanceTimersByTime(5);
      await flush();
      expect(f.section.textContent).toContain("版本 2");
    });

    it("has no more-versions button for a file with a single version, or on an older gateway", async () => {
      const one = [
        {
          seq: 1,
          objectId: "O1",
          size: 5,
          mime: "text/plain",
          contentHash: "a".repeat(64),
          createdAt: 1_700_000_000_000,
          current: true,
        },
      ];
      const single = fixture({ versions: one }, props);
      await flush();
      await single.versions();
      await flush();
      expect(single.section.textContent).toContain("版本 1");
      expect(
        Array.from(single.section.querySelectorAll("button")).some((b) =>
          (b.textContent ?? "").startsWith("更多版本"),
        ),
      ).toBe(false);
      const old = fixture({ fail: { "nexus.vault.versions": "unknown method" } }, props);
      await flush();
      await old.versions();
      await flush();
      expect(old.section.textContent).toBe("");
    });
  });

  it("shows the tasks that use the file as evidence, as text", async () => {
    const link = {
      evidenceId: "EV1",
      taskId: "T1",
      taskTitle: "<i>Refund</i> the order",
      taskStatus: "executing",
      claimIds: ["CL1", "CL2"],
      capturedAt: 1_700_000_000_000,
      bytesKept: true,
    };
    const f = fixture(
      {
        links: {
          total: 3,
          links: [
            link,
            { ...link, evidenceId: "EV2", taskId: "T2", claimIds: [], bytesKept: false },
          ],
        },
      },
      props,
    );
    await flush();
    await f.links();
    await flush();
    const dialog = f.section;
    expect(dialog.querySelector("i")).toBeNull();
    expect(dialog.textContent).toContain("<i>Refund</i> the order");
    expect(dialog.textContent).toContain("任务 T1");
    expect(dialog.textContent).toContain("证据 EV1");
    expect(dialog.textContent).toContain("支持的论断：CL1, CL2");
    expect(dialog.textContent).toContain("证据的原件已清理");
    expect(dialog.textContent).toContain("还有 1 条关联没有显示");
  });

  it("says so when no task uses the file, and hides the section on an older gateway", async () => {
    const none = fixture({}, props);
    await flush();
    await none.links();
    await flush();
    expect(none.section.textContent).toContain("还没有任务把这个文件作为证据使用。");
    const old = fixture({ fail: { "nexus.vault.links": "unknown method" } }, props);
    await flush();
    await old.links();
    await flush();
    expect(old.section.textContent).not.toContain("还没有任务把这个文件作为证据使用。");
  });

  describe("replace content and restore a version", () => {
    const twoVersions = [
      {
        seq: 2,
        objectId: "O2",
        size: 7,
        mime: "text/plain",
        contentHash: "b".repeat(64),
        createdAt: 1_700_000_200_000,
        current: true,
      },
      {
        seq: 1,
        objectId: "O1",
        size: 5,
        mime: "text/plain",
        contentHash: "a".repeat(64),
        createdAt: 1_700_000_000_000,
        current: false,
      },
    ];
    const choose = (dialog: HTMLElement, name: string, text: string) => {
      const picker = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
      const bytes = new TextEncoder().encode(text);
      Object.defineProperty(picker, "files", {
        configurable: true,
        value: [{ name, size: bytes.length, arrayBuffer: async () => bytes.buffer }],
      });
      picker.dispatchEvent(new Event("change"));
    };

    it("replaces the content through the replacement component and says which version it is now", async () => {
      const f = fixture({}, props);
      await flush();
      f.replace();
      await flush();
      vi.advanceTimersByTime(5);
      await flush();
      expect(f.container.querySelectorAll(".nx-dialog")).toHaveLength(1);
      const dialog = f.dialog();
      expect(dialog.querySelector(".nx-title")?.textContent).toBe("替换文件 F1ABC 的内容");
      expect(dialog.textContent).toContain("最多保留 5 个");
      const send = buttonByText(dialog, "替换") as HTMLButtonElement;
      expect(send.disabled).toBe(true);
      choose(dialog, "new.txt", "brand new");
      expect(send.disabled).toBe(false);
      send.click();
      await flush();
      await flush();
      const replace = f.calls.find((call) => call.method === "nexus.vault.replace");
      expect(replace?.params).toEqual({
        fileId: "F1ABC",
        dataBase64: toBase64(new TextEncoder().encode("brand new")),
      });
      expect(f.container.querySelector(".nx-notice")?.textContent).toContain("现在是版本 2");
      expect(f.container.querySelector(".nx-dialog")).toBeNull();
    });

    it("says so when the new content equals the current one", async () => {
      const f = fixture(
        { replace: { file: file(), deduplicated: true, replaced: { seq: 1, unchanged: true } } },
        props,
      );
      await flush();
      f.replace();
      await flush();
      vi.advanceTimersByTime(5);
      await flush();
      choose(f.dialog(), "same.txt", "hello");
      (buttonByText(f.dialog(), "替换") as HTMLButtonElement).click();
      await flush();
      await flush();
      expect(f.container.querySelector(".nx-notice")?.textContent).toContain("没有产生新版本");
    });

    it("offers no replace on a trashed file or a read-only connection", async () => {
      const trashed = fixture(
        { files: [file({ state: "trashed" })] },
        { view: "files", tab: "trash", file: "F1ABC" },
      );
      await flush();
      click(trashed.container, 'button[data-nx-act="file-open"]');
      await flush();
      expect(buttonByText(trashed.container, "替换内容")).toBeUndefined();
      const readonly = fixture({}, props, false);
      await flush();
      click(readonly.container, 'button[data-nx-act="file-open"]');
      await flush();
      expect(buttonByText(readonly.container, "替换内容")).toBeUndefined();
    });

    it("keeps the dialog open and shows the refusal when the gateway says no", async () => {
      const f = fixture(
        { fail: { "nexus.vault.replace": "the vault quota would be exceeded" } },
        props,
      );
      await flush();
      f.replace();
      await flush();
      vi.advanceTimersByTime(5);
      await flush();
      choose(f.dialog(), "new.txt", "x");
      (buttonByText(f.dialog(), "替换") as HTMLButtonElement).click();
      await flush();
      await flush();
      expect(f.dialog().textContent).toContain("the vault quota would be exceeded");
    });

    it("restores an older version, but never offers it for the current one", async () => {
      const f = fixture({ files: [file({ versionCount: 2 })], versions: twoVersions }, props);
      await flush();
      await f.versions();
      await flush();
      (buttonByText(f.section, "更多版本（2）") as HTMLButtonElement).click();
      await flush();
      const history = f.dialog();
      expect(history.textContent).toContain("最多保留 5 个版本");
      const restores = Array.from(history.querySelectorAll<HTMLButtonElement>("button")).filter(
        (b) => b.textContent === "恢复为此版本",
      );
      expect(restores).toHaveLength(1);
      restores[0]!.click();
      await flush();
      await flush();
      const call = f.calls.find((c) => c.method === "nexus.vault.restoreVersion");
      expect(call?.params).toEqual({ fileId: "F1ABC", version: 1 });
      expect(f.container.querySelector(".nx-notice")?.textContent).toContain("版本 1");
      expect(f.container.querySelector(".nx-notice")?.textContent).toContain("版本 3");
      expect(f.container.querySelector(".nx-dialog")).toBeNull();
    });

    it("shows a failed restore inside the history and keeps it open", async () => {
      const f = fixture(
        {
          files: [file({ versionCount: 2 })],
          versions: twoVersions,
          fail: { "nexus.vault.restoreVersion": "that version no longer exists" },
        },
        props,
      );
      await flush();
      await f.versions();
      await flush();
      (buttonByText(f.section, "更多版本（2）") as HTMLButtonElement).click();
      await flush();
      (buttonByText(f.dialog(), "恢复为此版本") as HTMLButtonElement).click();
      await flush();
      await flush();
      expect(f.dialog().textContent).toContain("恢复失败：that version no longer exists");
      expect((buttonByText(f.dialog(), "恢复为此版本") as HTMLButtonElement).disabled).toBe(false);
    });

    it("hides restore for a read-only connection", async () => {
      const f = fixture(
        { files: [file({ versionCount: 2 })], versions: twoVersions },
        props,
        false,
      );
      await flush();
      await f.versions();
      await flush();
      (buttonByText(f.section, "更多版本（2）") as HTMLButtonElement).click();
      await flush();
      expect(buttonByText(f.dialog(), "恢复为此版本")).toBeUndefined();
      expect(f.dialog().textContent).not.toContain("最多保留");
    });
  });

  it("builds the upload dialog and refuses to send before a file is chosen", async () => {
    const f = fixture({}, props);
    await flush();
    click(f.container, 'button[data-nx-act="file-new"]');
    const send = buttonByText(f.dialog(), "上传") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    const picker = f.dialog().querySelector<HTMLInputElement>('input[type="file"]')!;
    for (const size of [0, 1]) {
      Object.defineProperty(picker, "files", {
        configurable: true,
        value: [new File(["x".repeat(size)], "a.txt")],
      });
      picker.dispatchEvent(new Event("change"));
      expect(send.disabled).toBe(size === 0);
      expect(f.dialog().textContent?.includes("重新选择")).toBe(size === 0);
    }
  });
});

describe("toBase64", () => {
  it("encodes chunks larger than the spread limit", () => {
    const bytes = new Uint8Array(0x8000 * 2 + 3).fill(65);
    expect(atob(toBase64(bytes))).toBe("A".repeat(bytes.length));
  });
});

it("marks only the shared file among namesakes and clears its status on revoke", async () => {
  const shared = ["vault:F1ABC"];
  const f = fixture(
    {
      files: [file(), file({ id: "F2ABC" })],
      shared,
      share: (action) => {
        if (action === "revoke") {
          shared.pop();
          return { available: true };
        }
        return { available: true, item: { id: "one", url: "https://example.org/share/one" } };
      },
    },
    props,
  );
  await flush();
  expect(f.container.querySelector('[data-nx-id="F1ABC"]')?.textContent).toContain("已分享");
  expect(f.container.querySelector('[data-nx-id="F2ABC"]')?.textContent).not.toContain("已分享");
  click(f.container, '[data-nx-id="F1ABC"]');
  buttonByText(f.container, "管理分享")!.click();
  await flush();
  buttonByText(f.dialog(), "取消分享")!.click();
  await flush();
  expect(f.container.querySelector(".nx-wrow")?.textContent).not.toContain("已分享");
});
