import { tr } from "../src/i18n.js";
import { normalizeVaultName, type VaultFileRecord } from "../src/store/vault-types.js";
import { fileActionsFor, fileDownloadable, vaultDisplayName } from "../src/vault-ui.js";
import type { ActionContext } from "./actions.ts";
import { openDialog } from "./dialog.ts";
import {
  describeDownloadError,
  downloadFile,
  fetchFileBytes,
  verifyBytes,
} from "./file-download.ts";
import { openPublicShare } from "./public-share.ts";

const icons = {
  share: "M12 15V3m-5 5 5-5 5 5M4 13v6q0 2 2 2h12q2 0 2-2v-6",
  rename: "m4 16 13-13 4 4-13 13-5 1zM14 6l4 4",
  download: "M12 3v13m-5-5 5 5 5-5M4 21h16",
  pin: "M7 3h10l-2 7 4 4v1H5v-1l4-4-2-7M12 15v7",
  sensitivity: "M12 2 3 6v5q0 7 9 11 9-4 9-11V6zM12 8v5m0 3v.1",
  favorite: "M6 21V5q0-2 2-2h8q2 0 2 2v16l-6-4z",
  move: "M3 12h12m-5-5 5 5-5 5M14 3h4q3 0 3 3v12q0 3-3 3h-4",
  remove: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
  restore: "M3 10a9 9 0 1 1 2 8M3 4v6h6",
};

function shareFile(ctx: ActionContext, file: VaultFileRecord) {
  const zh = ctx.lang === "zh";
  let share: File | undefined;
  const webShare =
    typeof navigator.share === "function" && typeof navigator.canShare === "function";
  let closed = false;
  openDialog({
    ...ctx,
    title: zh ? "分享" : "Share",
    cancelLabel: tr(ctx.lang, "btn.cancel"),
    onClose: () => {
      closed = true;
    },
    build(body, changed) {
      const status = document.createElement("p");
      body.append(status);
      const fallback = () => {
        status.textContent = zh
          ? "当前环境不支持直接分享此文件，请下载后分享。"
          : "Download the file to share it on this device.";
        if (!webShare) {
          return;
        }
        const button = document.createElement("button");
        button.className = "nx-btn";
        button.textContent = tr(ctx.lang, "btn.download");
        button.addEventListener("click", () => void downloadFile(ctx, file));
        body.append(button);
      };
      if (!webShare) {
        fallback();
        return;
      }
      status.textContent = zh ? "正在准备文件…" : "Preparing file…";
      void (async () => {
        try {
          const { bytes, contentHash } = await fetchFileBytes(ctx.request, file.id, {
            signal: ctx.signal,
          });
          await verifyBytes(bytes, contentHash);
          if (closed) {
            return;
          }
          const candidate = new File(
            [
              bytes.buffer instanceof ArrayBuffer && bytes.byteLength === bytes.buffer.byteLength
                ? bytes.buffer
                : bytes.slice().buffer,
            ],
            file.displayName,
            { type: file.mime },
          );
          if (!navigator.canShare({ files: [candidate] })) {
            fallback();
            return;
          }
          share = candidate;
          status.textContent = vaultDisplayName(file);

          changed();
        } catch (error) {
          if (!closed) {
            status.textContent = ctx.redact(
              describeDownloadError(ctx.lang, error, { size: file.size }),
            );
          }
        }
      })();
    },
    actions: [
      {
        label: !webShare ? tr(ctx.lang, "btn.download") : zh ? "选择分享对象" : "Choose recipient",
        tone: "primary",
        enabled: () => !webShare || share !== undefined,
        run: async () => {
          if (!webShare) {
            await downloadFile(ctx, file);
            return;
          }
          if (share) {
            try {
              await navigator.share({ files: [share] });
            } catch (error) {
              if (!(error instanceof DOMException && error.name === "AbortError")) {
                throw error;
              }
            }
          }
        },
      },
    ],
  });
}

export function vaultDisplayPath(file: VaultFileRecord): string {
  return `${file.folder}/${vaultDisplayName(file)}`;
}

export function openFileMenu(
  ctx: ActionContext,
  file: VaultFileRecord,
  trigger: HTMLButtonElement,
) {
  const zh = ctx.lang === "zh";
  const displayName = vaultDisplayName(file);
  const menu = document.createElement("div");
  menu.className = "nx-file-menu";
  menu.setAttribute("role", "group");
  menu.setAttribute("aria-label", vaultDisplayPath(file));
  const lifecycle = new AbortController();
  const close = () => {
    lifecycle.abort();
    menu.remove();
    trigger.setAttribute("aria-expanded", "false");
  };
  const listen = { capture: true, signal: lifecycle.signal };
  ctx.signal.addEventListener("abort", close, listen);
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!event.composedPath().includes(menu)) {
        close();
      }
    },
    listen,
  );
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
        trigger.focus();
      }
    },
    listen,
  );
  const item = (icon: keyof typeof icons, label: string, run: () => void, divider = false) => {
    const button = document.createElement("button");
    button.type = "button";
    if (divider && menu.childElementCount) {
      menu.append(document.createElement("hr"));
    }
    if (icon === "remove") {
      button.className = "nx-file-danger";
    }
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", icons[icon]);
    svg.append(path);
    button.append(svg, label);
    button.addEventListener("click", () => {
      close();
      trigger.focus({ preventScroll: true });
      run();
    });
    menu.append(button);
  };
  const offered = fileActionsFor(file);
  const writable = ctx.canWrite !== false;
  const edit = writable && offered.includes("edit");
  const fileId = file.id;
  const change = async (method: string, params: Record<string, unknown> = {}) => {
    const reply = await ctx.request<{ outcome?: string; blockers?: unknown[] }>(method, {
      fileId,
      ...params,
    });
    const text =
      reply?.outcome === "cleanup_pending"
        ? tr(ctx.lang, "files.done.purgePending", {
            id: displayName,
            n: reply.blockers?.length ?? 0,
          })
        : zh
          ? "文件已更新"
          : "File updated";
    ctx.changed({ ok: true, text });
  };
  const immediate = (method: string, params?: Record<string, unknown>) =>
    void change(method, params).catch((error: unknown) => {
      if (!ctx.signal.aborted) {
        (ctx.notify ?? ctx.changed)({
          ok: false,
          text: ctx.redact(error instanceof Error ? error.message : String(error)),
        });
      }
    });
  const rename = zh ? "重命名" : "Rename";
  const move = zh ? "移动" : "Move";
  const dialog = {
    parent: ctx.parent,
    signal: ctx.signal,
    redact: ctx.redact,
    cancelLabel: tr(ctx.lang, "btn.cancel"),
  };
  const inbox = offered.includes("keep");
  const modify = (moving: boolean) => {
    const initial = moving ? file.folder : displayName;
    const input = document.createElement("input");
    input.value = initial;
    const invalidName = () => !moving && normalizeVaultName(input.value) === null;
    const title = moving ? move : rename;
    input.setAttribute("aria-label", title);
    if (moving) {
      input.placeholder = zh ? "目标文件夹，留空移至根目录" : "Folder, or leave blank for root";
    }
    openDialog({
      ...dialog,
      title,
      build(body, changed) {
        input.className = "nx-file-input";
        const feedback = document.createElement("p");
        feedback.className = "error";
        feedback.setAttribute("role", "alert");
        feedback.hidden = true;
        input.addEventListener("input", () => {
          const invalid = invalidName();
          input.setAttribute("aria-invalid", String(invalid));
          feedback.hidden = !invalid;
          feedback.textContent = invalid
            ? /[\\/]/.test(input.value)
              ? zh
                ? "文件名不能包含斜杠或反斜杠。请使用移动操作设置文件夹。"
                : "File names cannot contain slashes or backslashes. Use Move to choose a folder."
              : zh
                ? "请输入有效的文件名。"
                : "Enter a valid file name."
            : "";
          changed();
        });
        if (moving && inbox) {
          const hint = document.createElement("p");
          hint.textContent = zh
            ? "从收件箱移至文档库，留空保存到根目录。"
            : "Move from Inbox to the library. Leave blank for the root folder.";
          body.append(hint);
        }
        body.append(input, feedback);
        input.setSelectionRange(
          0,
          moving
            ? initial.length
            : initial.lastIndexOf(".") > 0
              ? initial.lastIndexOf(".")
              : initial.length,
        );
      },
      actions: [
        {
          label: title,
          tone: "primary",
          enabled: () => (moving && inbox) || (input.value.trim() !== initial && !invalidName()),
          run: () =>
            moving
              ? change(inbox ? "nexus.vault.keep" : "nexus.vault.move", {
                  folder: input.value.trim(),
                })
              : change("nexus.vault.rename", { displayName: input.value.trim() }),
        },
      ],
    });
  };
  if (fileDownloadable(file)) {
    item(
      "share",
      trigger.querySelector(".nx-shared") ? tr(ctx.lang, "shares.manage") : zh ? "分享" : "Share",
      () =>
        writable
          ? void openPublicShare(ctx, file, () => shareFile(ctx, file))
          : shareFile(ctx, file),
    );
  }
  if (edit) {
    item("rename", rename, () => modify(false));
  }
  if (fileDownloadable(file)) {
    item("download", tr(ctx.lang, "btn.download"), () => void downloadFile(ctx, file));
  }
  if (edit) {
    item("move", move, () => modify(true));
  }
  if (writable && offered.includes("pin")) {
    const pinned = file.pinnedAt != null;
    item(
      "pin",
      tr(ctx.lang, pinned ? "files.act.unpin" : "files.act.pin"),
      () => immediate("nexus.vault.pin", { pinned: !pinned }),
      true,
    );
  }
  if (writable && offered.includes("favorite")) {
    item(
      "favorite",
      tr(ctx.lang, file.favorite ? "files.act.unfavorite" : "files.act.favorite"),
      () => immediate("nexus.vault.pin", { favorite: !file.favorite }),
    );
  }
  if (writable && offered.includes("sensitivity")) {
    const sensitive = file.sensitivity === "sensitive";
    item(
      "sensitivity",
      tr(ctx.lang, sensitive ? "files.act.markNormal" : "files.act.markSensitive"),
      () =>
        immediate("nexus.vault.setSensitivity", {
          sensitivity: sensitive ? "normal" : "sensitive",
        }),
    );
  }
  if (writable && offered.includes("restore")) {
    item("restore", tr(ctx.lang, "files.act.restore"), () => immediate("nexus.vault.restore"));
  }
  const purge = file.state !== "active" && offered.includes("purge");
  if (writable && (purge || offered.includes("discard") || offered.includes("trash"))) {
    const label = tr(ctx.lang, purge ? "files.act.purge" : "files.act.trash");
    item(
      "remove",
      label,
      () => {
        const check = document.createElement("input");
        openDialog({
          ...dialog,
          title: label,
          build(body, changed) {
            const target = vaultDisplayPath(file);
            body.style.overflowWrap = "anywhere";
            body.textContent = zh ? `将“${target}”移入回收站？` : `Move “${target}” to trash?`;
            if (purge) {
              const ack = document.createElement("label");
              check.type = "checkbox";
              check.addEventListener("change", changed);
              ack.append(
                check,
                zh
                  ? `永久删除“${target}”，此操作无法撤销。`
                  : `Permanently delete “${target}”. This cannot be undone.`,
              );
              body.replaceChildren(ack);
            }
          },
          actions: [
            {
              label,
              tone: "danger",
              enabled: () => !purge || check.checked,
              run: () =>
                purge
                  ? change("nexus.vault.purge", { confirmFileId: fileId })
                  : change(
                      offered.includes("discard") ? "nexus.vault.discard" : "nexus.vault.trash",
                    ),
            },
          ],
        });
      },
      true,
    );
  }
  if (!menu.childElementCount) {
    menu.textContent = zh ? "暂无可用操作" : "No actions available";
  }
  trigger.setAttribute("aria-expanded", "true");
  ctx.parent.append(menu);
  const position = () => {
    if (!trigger.isConnected) {
      close();
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const top = rect.bottom + 4;
    menu.style.left = Math.max(8, Math.min(rect.right, innerWidth - 8) - menu.offsetWidth) + "px";
    menu.style.top =
      Math.max(
        8,
        top + menu.offsetHeight <= innerHeight - 8 ? top : rect.top - 4 - menu.offsetHeight,
      ) + "px";
  };
  position();
  window.addEventListener("resize", position, listen);
  document.addEventListener("scroll", position, listen);
  // WebKit can focus the surrounding panel on mouse down, removing the menu before click.
  menu.addEventListener("mousedown", (event) => {
    if (event.button === 0) {
      event.preventDefault();
    }
  });
  menu.addEventListener("focusout", (event) => {
    if (event.relatedTarget instanceof Node && !menu.contains(event.relatedTarget)) {
      close();
    }
  });
  menu.querySelector("button")?.focus({ preventScroll: true });
}
