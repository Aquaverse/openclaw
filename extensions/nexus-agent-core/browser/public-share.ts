import { tr } from "../src/i18n.js";
import type { VaultFileRecord } from "../src/store/vault-types.js";
import { vaultDisplayName } from "../src/vault-ui.js";
import type { ActionContext } from "./actions.ts";
import { openDialog } from "./dialog.ts";
import { needsShareLogin, sharesChanged } from "./share-status.ts";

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
  const failed = (error?: unknown) =>
    tr(ctx.lang, needsShareLogin(error) ? "shares.signIn" : "shares.failed");
  const show = ({ item }: Status) => {
    if (ctx.signal.aborted) {
      return;
    }
    openDialog({
      ...ctx,
      title: tr(ctx.lang, "shares.title"),
      cancelLabel: tr(ctx.lang, "btn.close"),
      build(body) {
        const title = document.createElement("strong");
        title.style.overflowWrap = "anywhere";
        title.textContent = vaultDisplayName(file);
        const notice = document.createElement("p");
        notice.textContent =
          tr(ctx.lang, "shares.access") + (zh ? "" : " ") + tr(ctx.lang, "shares.snapshot");
        body.append(title, notice);
        if (item) {
          const link = document.createElement("input");
          link.readOnly = true;
          link.style.width = "100%";
          link.value = item.url;
          link.setAttribute("aria-label", tr(ctx.lang, "shares.link"));
          link.addEventListener("click", () => link.select());
          body.append(link);
          if (item.expiresAt) {
            const expiry = document.createElement("p");
            expiry.textContent = tr(ctx.lang, "shares.expiry", {
              date: new Date(item.expiresAt).toLocaleString(zh ? "zh-CN" : "en"),
            });
            body.append(expiry);
          }
        }
      },
      actions: [
        ...(item
          ? [
              {
                label: tr(ctx.lang, "shares.revoke"),
                tone: "danger" as const,
                run: async () => {
                  try {
                    await request("revoke", item.id);
                    sharesChanged();
                  } catch (error) {
                    throw new Error(failed(error), { cause: error });
                  }
                  (ctx.notify ?? ctx.changed)({
                    ok: true,
                    text: tr(ctx.lang, "shares.revoked"),
                  });
                },
              },
            ]
          : []),
        {
          label: tr(ctx.lang, item ? "shares.update" : "shares.publish"),
          enabled: () => file.sensitivity === "normal",
          run: async () => {
            try {
              const next = await request("publish", item?.id ?? null);
              if (!next.item) {
                throw new Error(failed());
              }
              sharesChanged();
              show(next);
            } catch (error) {
              throw new Error(failed(error), { cause: error });
            }
          },
        },
        ...(item
          ? [
              {
                label: tr(ctx.lang, "shares.copy"),
                run: async () => {
                  try {
                    await navigator.clipboard.writeText(item.url);
                  } catch {
                    throw new Error(tr(ctx.lang, "shares.manual"));
                  }
                  (ctx.notify ?? ctx.changed)({
                    ok: true,
                    text: tr(ctx.lang, "shares.copied"),
                  });
                },
              },
            ]
          : []),
      ],
    });
  };
  let closed = false;
  const dismiss = openDialog({
    ...ctx,
    title: tr(ctx.lang, "shares.title"),
    cancelLabel: tr(ctx.lang, "btn.close"),
    actions: [],
    build(body) {
      body.setAttribute("role", "status");
      body.textContent = tr(ctx.lang, "shares.check");
    },
    onClose() {
      closed = true;
    },
  });
  try {
    const status = await request("status");
    if (closed || ctx.signal.aborted) {
      return;
    }
    dismiss();
    if (status?.available) {
      show(status);
    } else {
      local();
    }
  } catch (error) {
    if (!closed && !ctx.signal.aborted) {
      dismiss();
      (ctx.notify ?? ctx.changed)({ ok: false, text: failed(error) });
    }
  }
}
