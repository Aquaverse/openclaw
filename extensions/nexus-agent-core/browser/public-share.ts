import type { VaultFileRecord } from "../src/store/vault-types.js";
import type { ActionContext } from "./actions.ts";
import { openDialog } from "./dialog.ts";

type Status = { available: boolean; item?: { id: string; url: string; expiresAt: string | null } };
export async function openPublicShare(
  ctx: ActionContext,
  file: VaultFileRecord,
  local: () => void,
) {
  const zh = ctx.lang === "zh";
  const request = (action: string, shareId?: string | null) =>
    ctx.request<Status>("nexus.vault.share", {
      action,
      fileId: file.id,
      ...(shareId === undefined ? {} : { shareId }),
      ...(action === "publish" ? { name: file.displayName, contentHash: file.contentHash } : {}),
    });
  const failed = zh
    ? "分享失败，请检查登录状态、文件大小和分享服务后重试。"
    : "Sharing failed. Check sign-in, file size and service availability.";
  const show = ({ item }: Status) => {
    if (ctx.signal.aborted) {
      return;
    }
    openDialog({
      ...ctx,
      title: zh ? "公开分享" : "Public share",
      cancelLabel: zh ? "关闭" : "Close",
      build(body) {
        const title = document.createElement("strong");
        title.style.overflowWrap = "anywhere";
        title.textContent = file.displayName;
        const notice = document.createElement("p");
        notice.textContent = zh
          ? "任何获得链接的人都可以查看，无需登录。只发布当前文件的副本。"
          : "Anyone with the link can view this file without signing in. Only a snapshot of this file is published.";
        body.append(title, notice);
        if (item) {
          const link = document.createElement("input");
          link.readOnly = true;
          link.style.width = "100%";
          link.value = item.url;
          link.setAttribute("aria-label", zh ? "公开链接" : "Public link");
          link.addEventListener("click", () => link.select());
          body.append(link);
          if (item.expiresAt) {
            const expiry = document.createElement("p");
            expiry.textContent =
              (zh ? "有效期至 " : "Expires ") +
              new Date(item.expiresAt).toLocaleString(zh ? "zh-CN" : "en");
            body.append(expiry);
          }
        }
      },
      actions: [
        ...(item
          ? [
              {
                label: zh ? "撤销分享" : "Revoke",
                tone: "danger" as const,
                run: async () => {
                  try {
                    await request("revoke", item.id);
                  } catch {
                    throw new Error(failed);
                  }
                  (ctx.notify ?? ctx.changed)({
                    ok: true,
                    text: zh ? "分享已撤销" : "Share revoked",
                  });
                },
              },
            ]
          : []),
        {
          label: item ? (zh ? "更新原链接" : "Update link") : zh ? "创建公开链接" : "Publish link",
          enabled: () => file.sensitivity === "normal",
          run: async () => {
            try {
              const next = await request("publish", item?.id ?? null);
              if (!next.item) {
                throw new Error(failed);
              }
              show(next);
            } catch {
              throw new Error(failed);
            }
          },
        },
        ...(item
          ? [
              {
                label: zh ? "复制链接" : "Copy link",
                run: async () => {
                  await navigator.clipboard.writeText(item.url);
                  (ctx.notify ?? ctx.changed)({
                    ok: true,
                    text: zh ? "链接已复制" : "Link copied",
                  });
                },
              },
            ]
          : []),
      ],
    });
  };
  try {
    const status = await request("status");
    if (ctx.signal.aborted) {
      return;
    }
    if (status?.available) {
      show(status);
    } else {
      local();
    }
  } catch {
    if (!ctx.signal.aborted) {
      (ctx.notify ?? ctx.changed)({ ok: false, text: failed });
    }
  }
}
