import type { ControlUiView } from "openclaw/plugin-sdk/control-ui";
import { resolveLang, tr } from "../src/i18n.js";
import { openDialog } from "./dialog.ts";
import { needsShareLogin, sharesChanged } from "./share-status.ts";
import { NEXUS_CSS } from "./style.ts";

type Share = {
  id: string;
  name: string;
  source: string;
  url: string;
  expiresAt: string | null;
  jobId: string | null;
};
export type Listing = { items: Share[]; limit: number | null };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
export const mountShares: ControlUiView = (container, initial) => {
  let ctx = initial;
  let lang = resolveLang(ctx.host.locale);
  let active: AbortController | undefined;
  let previous = "";
  const root = element("div");
  root.className = "nexus-page nx-shares";
  const style = element(
    "style",
    NEXUS_CSS +
      `
.nexus-page.nx-shares{display:block;padding:clamp(16px,5vw,64px);box-sizing:border-box;overflow:auto;height:100%}
.nx-shares .nx-share-main{max-width:1040px;margin:auto}
.nx-shares header,.nx-shares article,.nx-shares .nx-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.nx-shares h1{font-size:26px;margin:0 auto 0 0}
.nx-shares .nx-quota{font-size:14px;background:var(--nx-soft);padding:5px 12px;border-radius:20px}
.nx-shares p,.nx-shares small{color:var(--nx-sub);font-size:14px}
.nx-shares article{padding:20px 0;border-top:1px solid var(--nx-line)}
.nx-shares .nx-info{flex:1 1 310px;min-width:0;overflow-wrap:anywhere}
.nx-shares small{display:block;margin:3px 0 8px}
.nx-shares input{font:13px var(--nx-font);box-sizing:border-box;width:100%;color:var(--nx-sub);background:var(--nx-soft);border:none;border-radius:7px;padding:8px 10px}
.nx-shares .nx-btn{font-size:14px;padding:6px 12px;border-radius:9px}
.nx-shares .nx-btn:hover{background:var(--nx-soft);color:var(--nx-text)}
`,
  );
  container.append(root);
  async function load() {
    active?.abort();
    const { signal } = (active = new AbortController());
    root.replaceChildren(style);
    if (!ctx.presented || ctx.signal.aborted) {
      return;
    }
    const main = element("section");
    main.className = "nx-share-main";
    const header = element("header");
    const refresh = element("button", tr(lang, "nav.refresh"));
    refresh.className = "nx-btn";
    refresh.addEventListener("click", () => void load());
    const quota = element("span");
    quota.className = "nx-quota";
    quota.hidden = true;
    header.append(element("h1", tr(lang, "nav.rail.shares")), quota, refresh);
    const message = element("p", tr(lang, "shares.loading"));
    message.setAttribute("role", "status");
    main.append(header, element("p", tr(lang, "shares.access")), message);
    root.append(main);
    try {
      if (!ctx.host.connection.connected || !ctx.host.connection.canWrite) {
        throw new Error();
      }
      const listing = await ctx.host.request<Listing>("nexus.shares.manage", { action: "list" });
      if (signal.aborted) {
        return;
      }
      const { items, limit } = listing;
      const updateCount = () => {
        quota.hidden = false;
        quota.textContent = tr(lang, limit ? "shares.quota" : "shares.default", {
          count: items.length,
          limit: limit ?? 100,
        });
        message.textContent =
          items.length === 0
            ? tr(lang, "shares.empty")
            : limit && items.length >= limit
              ? tr(lang, "shares.full")
              : "";
      };
      updateCount();
      for (const item of items) {
        const row = element("article");
        const info = element("div");
        info.className = "nx-info";
        const details = [
          tr(lang, item.source.startsWith("vault:") ? "nav.rail.library" : "shares.chat"),
        ];
        if (item.jobId) {
          details.push(tr(lang, "shares.job"));
        }
        details.push(
          item.expiresAt
            ? tr(lang, "shares.expiry", {
                date: new Date(item.expiresAt).toLocaleString(ctx.host.locale || "zh-CN"),
              })
            : tr(lang, "shares.forever"),
        );
        const url = element("input");
        url.readOnly = true;
        url.value = item.url;
        url.setAttribute("aria-label", tr(lang, "shares.link") + " · " + item.name);
        url.addEventListener("click", () => url.select());
        info.append(element("strong", item.name), element("small", details.join(" · ")), url);
        const actions = element("div");
        actions.className = "nx-actions";
        const copy = element("button", tr(lang, "shares.copy"));
        copy.className = "nx-btn";
        copy.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(item.url);
            copy.textContent = tr(lang, "shares.copied");
          } catch {
            url.select();
            message.textContent = tr(lang, "shares.manual");
          }
        });
        const revoke = element("button", tr(lang, "shares.revoke"));
        revoke.className = "nx-btn nx-danger";
        revoke.addEventListener("click", () =>
          openDialog({
            parent: root,
            signal,
            title: tr(lang, "shares.revoke"),
            cancelLabel: tr(lang, "btn.cancel"),
            redact: (text) => text,
            build(body) {
              body.textContent = tr(lang, "shares.confirm", { name: item.name });
            },
            actions: [
              {
                label: tr(lang, "shares.revoke"),
                tone: "danger",
                run: async () => {
                  try {
                    await ctx.host.request("nexus.shares.manage", {
                      action: "revoke",
                      id: item.id,
                    });
                  } catch (error) {
                    throw new Error(
                      tr(lang, needsShareLogin(error) ? "shares.signIn" : "shares.revokeError"),
                      { cause: error },
                    );
                  }
                  if (signal.aborted) {
                    return;
                  }
                  sharesChanged();
                  row.remove();
                  items.splice(items.indexOf(item), 1);
                  updateCount();
                  message.textContent = tr(lang, "shares.revoked") + " " + message.textContent;
                },
              },
            ],
          }),
        );
        actions.append(copy, revoke);
        row.append(info, actions);
        main.append(row);
      }
    } catch (error) {
      if (!signal.aborted) {
        message.textContent = tr(
          lang,
          needsShareLogin(error) ? "shares.signIn" : "shares.loadError",
        );
      }
    }
  }
  const update = (next: typeof initial) => {
    ctx = next;
    lang = resolveLang(ctx.host.locale);
    const key = [
      ctx.presented,
      ctx.host.locale,
      ctx.host.connection.connected,
      ctx.host.connection.canWrite,
    ].join("|");
    if (previous !== key) {
      previous = key;
      void load();
    }
  };
  const dispose = () => {
    active?.abort();
    root.remove();
  };
  initial.signal.addEventListener("abort", dispose, { once: true });
  update(initial);
  return { update, dispose };
};
