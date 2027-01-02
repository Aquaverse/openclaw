// File intake and content search. Search results use the same menu as library rows.
import { type MsgKey, tr } from "../src/i18n.js";
import type { VaultExtractionStatus } from "../src/store/vault-text-types.js";
import type { VaultFileRecord } from "../src/store/vault-types.js";
import { VAULT_UPLOAD_MAX_BYTES } from "../src/vault-ui.js";
import type { ImportRefusal } from "../src/vault/vault-import.js";
import type { ActionContext } from "./actions.ts";
import { openDialog } from "./dialog.ts";
import { openFileMenu, vaultDisplayPath } from "./file-menu.ts";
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
  openDialog({
    parent: ctx.parent,
    signal: ctx.signal,
    redact: ctx.redact,
    cancelLabel: tr(ctx.lang, "btn.cancel"),
    title: tr(ctx.lang, "files.up.title"),
    isolateBackground: true,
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
      const status = note(body, "", "error");
      status.id =
        picker.closest('[role="dialog"]')!.getAttribute("aria-labelledby") + "-file-status";
      status.setAttribute("role", "status");
      picker.setAttribute("aria-describedby", status.id);
      picker.addEventListener("change", () => {
        chosen = picker.files?.[0];
        const warning =
          chosen?.size === 0
            ? tr(ctx.lang, "files.up.empty")
            : chosen && chosen.size > VAULT_UPLOAD_MAX_BYTES
              ? tr(ctx.lang, "files.up.tooBig", { max: VAULT_UPLOAD_MAX_BYTES })
              : "";
        status.textContent = warning;
        picker.setAttribute("aria-invalid", String(Boolean(warning)));
        changed();
      });
      const folderInput = document.createElement("input");
      field(body, tr(ctx.lang, "files.up.folder"), folderInput);
      folderInput.addEventListener("input", () => {
        folder = folderInput.value;
      });
      note(body, tr(ctx.lang, "files.hintActions"));
    },
  });
}

// ------------------------------------------------------------------ import from a path

const refusalMessages = {
  not_absolute: "files.imp.absolute",
  not_found: "files.imp.notFound",
  outside_roots: "files.imp.outside",
  forbidden_location: "files.imp.forbidden",
  not_regular_file: "files.imp.regular",
  too_large: "files.imp.size",
  replaced_while_opening: "files.imp.changed",
  unreadable: "files.imp.unreadable",
} satisfies Record<ImportRefusal, MsgKey>;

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
            // Older hosts only forwarded the RPC message.
            const reason =
              detail ??
              /import refused:\s*(\w+)/iu.exec(message)?.[1] ??
              (/\boutside_roots?\b/u.test(message) ? "outside_roots" : undefined);
            if (!reason) {
              throw error;
            }
            const key = Object.entries(refusalMessages).find(
              ([code]) => code === (reason === "outside_root" ? "outside_roots" : reason),
            )?.[1];
            throw new Error(tr(ctx.lang, key ?? "files.imp.refused"), { cause: error });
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
          const path = vaultDisplayPath(item);
          const name = document.createElement("span");
          name.className = "nx-value";
          name.textContent = path;
          const open = document.createElement("button");
          open.type = "button";
          open.className = "nx-btn";
          open.textContent = "•••";
          open.setAttribute("aria-label", path);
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
