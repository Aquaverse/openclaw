// File intake and content search. Search results use the same menu as library rows.
import { tr } from "../src/i18n.js";
import type { VaultExtractionStatus } from "../src/store/vault-text-types.js";
import type { VaultFileRecord } from "../src/store/vault-types.js";
import { VAULT_UPLOAD_MAX_BYTES, vaultDisplayName } from "../src/vault-ui.js";
import type { ActionContext } from "./actions.ts";
import { openDialog } from "./dialog.ts";
import { openFileMenu } from "./file-menu.ts";
import { note, toBase64 } from "./file-parts.ts";

function field<T extends HTMLInputElement | HTMLTextAreaElement>(
  body: HTMLElement,
  label: string,
  input: T,
): T {
  const row = document.createElement("label");
  row.className = "nx-row";
  const name = document.createElement("span");
  name.className = "nx-label";
  name.textContent = label;
  // Names and paths are machine-ish text: no capitalising, autocorrect or spell-check.
  input.setAttribute("autocapitalize", "off");
  input.setAttribute("autocorrect", "off");
  input.setAttribute("autocomplete", "off");
  input.setAttribute("spellcheck", "false");
  row.append(name, input);
  body.append(row);
  return input;
}

export { toBase64 };

// ------------------------------------------------------------------ upload

export function fileUploadDialog(ctx: ActionContext): void {
  let chosen: File | undefined;
  let folder = "";
  let status: HTMLElement | undefined;
  openDialog({
    parent: ctx.parent,
    signal: ctx.signal,
    redact: ctx.redact,
    cancelLabel: tr(ctx.lang, "btn.cancel"),
    title: tr(ctx.lang, "files.up.title"),
    actions: [
      {
        label: tr(ctx.lang, "files.up.send"),
        tone: "primary",
        enabled: () =>
          chosen !== undefined && chosen.size > 0 && chosen.size <= VAULT_UPLOAD_MAX_BYTES,
        run: async () => {
          const file = chosen;
          if (!file) {
            return;
          }
          const bytes = new Uint8Array(await file.arrayBuffer());
          const reply = await ctx.request<{ file?: { id: string }; deduplicated?: boolean }>(
            "nexus.vault.upload",
            {
              name: file.name,
              dataBase64: toBase64(bytes),
              ...(folder.trim() !== "" ? { folder: folder.trim() } : {}),
            },
          );
          ctx.changed({
            ok: true,
            text: tr(ctx.lang, reply.deduplicated === true ? "files.up.dedup" : "files.up.done", {
              name: file.name,
            }),
          });
        },
      },
    ],
    build: (body, changed) => {
      const picker = document.createElement("input");
      picker.type = "file";
      field(body, tr(ctx.lang, "files.up.pick"), picker);
      picker.addEventListener("change", () => {
        chosen = picker.files?.[0];
        if (status) {
          status.className = "error";
          status.textContent =
            chosen?.size === 0
              ? tr(ctx.lang, "files.up.empty")
              : chosen && chosen.size > VAULT_UPLOAD_MAX_BYTES
                ? tr(ctx.lang, "files.up.tooBig", { max: VAULT_UPLOAD_MAX_BYTES })
                : "";
        }
        changed();
      });
      const folderInput = document.createElement("input");
      field(body, tr(ctx.lang, "files.up.folder"), folderInput);
      folderInput.addEventListener("input", () => {
        folder = folderInput.value;
      });
      status = note(body, "", "error");
      note(body, tr(ctx.lang, "files.hintActions"));
    },
  });
}

// ------------------------------------------------------------------ import from a path

export function fileImportDialog(ctx: ActionContext): void {
  let path = "";
  openDialog({
    parent: ctx.parent,
    signal: ctx.signal,
    redact: ctx.redact,
    cancelLabel: tr(ctx.lang, "btn.cancel"),
    title: tr(ctx.lang, "files.imp.title"),
    isolateBackground: true,
    actions: [
      {
        label: tr(ctx.lang, "files.imp.send"),
        tone: "primary",
        enabled: () => path.trim() !== "",
        run: async () => {
          try {
            const reply = await ctx.request<{ file?: { displayName: string } }>(
              "nexus.vault.importPath",
              { path: path.trim() },
            );
            ctx.changed({
              ok: true,
              text: tr(ctx.lang, "files.imp.done", {
                name: reply.file?.displayName ?? path.trim(),
              }),
            });
          } catch (error) {
            // The import service returns a machine-readable refusal reason.
            const detail = (error as { details?: { reason?: string } } | undefined)?.details
              ?.reason;
            const message = error instanceof Error ? error.message : String(error);
            throw new Error(
              detail === "outside_roots" ||
                detail === "outside_root" ||
                message.includes("outside_roots")
                ? tr(ctx.lang, "files.imp.outside")
                : detail
                  ? tr(ctx.lang, "files.imp.refused", { reason: detail })
                  : message,
              { cause: error },
            );
          }
        },
      },
    ],
    build: (body, changed) => {
      const input = document.createElement("input");
      input.placeholder = tr(ctx.lang, "files.imp.placeholder");
      field(body, tr(ctx.lang, "files.imp.path"), input);
      input.addEventListener("input", () => {
        path = input.value;
        changed();
      });
      note(body, tr(ctx.lang, "files.imp.note"));
    },
  });
}

// ------------------------------------------------------------------ content search

type SearchReply = {
  items: VaultFileRecord[];
  total: number;
  mode: "fts" | "like";
  unindexed: { pending: number; failed: number; unsupported: number };
  extraction?: Record<string, VaultExtractionStatus>;
};

/** Search by what the files say. Only matching file names appear here. */
export function fileSearchDialog(ctx: ActionContext): void {
  openDialog({
    parent: ctx.parent,
    signal: ctx.signal,
    redact: ctx.redact,
    cancelLabel: tr(ctx.lang, "btn.close"),
    title: tr(ctx.lang, "files.sr.title"),
    actions: [],
    build: (body) => {
      const input = document.createElement("input");
      input.placeholder = tr(ctx.lang, "files.sr.placeholder");
      field(body, tr(ctx.lang, "files.sr.query"), input);
      const go = document.createElement("button");
      go.type = "button";
      go.className = "nx-btn nx-primary";
      go.textContent = tr(ctx.lang, "files.sr.go");
      body.append(go);
      const status = note(body, "");
      const results = document.createElement("div");
      body.append(results);
      note(body, tr(ctx.lang, "files.sr.hint"));

      const show = (reply: SearchReply) => {
        results.replaceChildren();
        for (const item of reply.items) {
          const row = document.createElement("div");
          row.className = "nx-row";
          const displayName = vaultDisplayName(item);
          const name = document.createElement("span");
          name.className = "nx-value";
          name.textContent = item.folder === "" ? displayName : `${item.folder}/${displayName}`;
          const open = document.createElement("button");
          open.type = "button";
          open.className = "nx-btn";
          open.textContent = "•••";
          open.setAttribute("aria-label", displayName);
          open.addEventListener("click", () =>
            openFileMenu(
              {
                ...ctx,
                changed(notice) {
                  ctx.changed(notice);
                  if (notice.ok && body.isConnected && !ctx.signal.aborted) {
                    void run();
                  }
                },
              },
              item,
              open,
            ),
          );
          row.append(name, open);
          results.append(row);
        }
        const unsearched =
          reply.unindexed.pending + reply.unindexed.failed + reply.unindexed.unsupported;
        status.className = "muted";
        status.textContent =
          (reply.total === 0
            ? tr(ctx.lang, "files.sr.none")
            : tr(ctx.lang, "files.sr.found", { n: reply.total })) +
          (unsearched > 0
            ? ` ${tr(ctx.lang, "files.sr.notSearchable", {
                n: unsearched,
                pending: reply.unindexed.pending,
                failed: reply.unindexed.failed,
                unsupported: reply.unindexed.unsupported,
              })}`
            : "");
      };
      let latest = 0;
      const run = async () => {
        const request = ++latest;
        results.replaceChildren();
        const query = input.value.trim();
        if (query === "") {
          status.textContent = "";
          go.disabled = false;
          return;
        }
        go.disabled = true;
        status.className = "muted";
        status.textContent = tr(ctx.lang, "files.sr.searching");
        try {
          const reply = await ctx.request<SearchReply>("nexus.vault.search", { query, limit: 50 });
          if (request === latest && !ctx.signal.aborted) {
            show(reply);
          }
        } catch (error) {
          if (request === latest && !ctx.signal.aborted) {
            results.replaceChildren();
            status.className = "error";
            status.textContent = ctx.redact(error instanceof Error ? error.message : String(error));
          }
        } finally {
          if (request === latest) {
            go.disabled = false;
          }
        }
      };
      go.addEventListener("click", () => void run());
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          void run();
        }
      });
    },
  });
}
