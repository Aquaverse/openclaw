import { tr, DEFAULT_LANG, type Lang, type MsgKey } from "./i18n.js";
import type { VaultExtractionStatus } from "./store/vault-text-types.js";
import type { VaultFileRecord, VaultStatsResult } from "./store/vault-types.js";
import { esc } from "./ui-render.js";
import { VAULT_COLLECTION_LABEL, VAULT_STATE_LABEL } from "./vault-labels.js";
import {
  FILE_TABS,
  fileLink,
  vaultDisplayName,
  formatBytes,
  tabCounts,
  type FileQuery,
  type FileTab,
} from "./vault-ui.js";

export type FilesPageData = {
  files: readonly VaultFileRecord[];
  total: number;
  extraction?: Readonly<Record<string, VaultExtractionStatus>>;
  query: FileQuery;
  stats: Pick<VaultStatsResult, "files" | "objectBytes" | "reservedBytes">;
};

export type FilesPageOptions = {
  actions?: boolean;
  lang?: Lang;
  basePath?: string;
};

const TAB_LABEL: Record<FileTab, MsgKey> = {
  all: "files.tab.all",
  inbox: "files.tab.inbox",
  vault: "files.tab.vault",
  deliverable: "files.tab.deliverable",
  trash: "files.tab.trash",
  damaged: "files.tab.damaged",
};

const COLLECTION_LABEL = VAULT_COLLECTION_LABEL;
const STATE_LABEL = VAULT_STATE_LABEL;

const two = (value: number) => String(value).padStart(2, "0");
const mmdd = (ms: number): string => {
  const d = new Date(ms);
  return `${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

/** The type tile of a row: the file's own extension, or the media type when the name has none. */
export function fileBadge(file: Pick<VaultFileRecord, "displayName" | "mime">): string {
  const extension = /\.([A-Za-z0-9]{1,6})$/.exec(file.displayName)?.[1];
  if (extension !== undefined) {
    return extension.toUpperCase();
  }
  const subtype = file.mime.split("/")[1] ?? file.mime;
  return subtype.slice(0, 4).toUpperCase();
}

const BADGE_TONE: Record<string, string> = {
  PDF: "rose",
  PNG: "blue",
  JPG: "blue",
  JPEG: "blue",
  GIF: "blue",
  SVG: "blue",
  XLSX: "green",
  XLS: "green",
  CSV: "green",
  DOCX: "accent",
  DOC: "accent",
  PPTX: "amber",
  PPT: "amber",
  MD: "gray",
  TXT: "gray",
  ZIP: "amber",
  M4A: "gray",
  MP3: "gray",
  MP4: "gray",
};
const toneOf = (tileText: string): string => BADGE_TONE[tileText] ?? "gray";

function typeTile(file: VaultFileRecord, extra = ""): string {
  const text = fileBadge(file);
  return `<span class="nx-ftile nx-t-${toneOf(text)}${extra}">${esc(text)}</span>`;
}

function marker(act: string, id: string | undefined, className: string, inner: string): string {
  return `<button class="${className}" data-nx-act="${act}"${id === undefined ? "" : ` data-nx-id="${esc(id)}"`}>${inner}</button>`;
}

function row(file: VaultFileRecord, { query, extraction }: FilesPageData, lang: Lang): string {
  const on = query.file === file.id ? " on" : "";
  // The date sits at the right end of the title row; the meta line says where the file lives and how big it is.
  const meta = [file.folder || tr(lang, COLLECTION_LABEL[file.collection]), formatBytes(file.size)];
  const tags = [
    file.sensitivity === "sensitive" ? tr(lang, "files.tag.sensitive") : "",
    file.state === "active" &&
    file.sensitivity === "normal" &&
    extraction?.[file.id]?.state === "skipped"
      ? tr(lang, "files.tx.skipped")
      : "",
    file.pinnedAt != null ? tr(lang, "files.tag.pinned") : "",
    file.favorite ? tr(lang, "files.tag.favorite") : "",
    file.state !== "active" ? tr(lang, STATE_LABEL[file.state]) : "",
  ].filter((tag) => tag !== "");
  return (
    `<button class="nx-wrow${on}" data-nx-act="file-open" data-nx-id="${esc(file.id)}">` +
    typeTile(file) +
    `<span class="nx-wm"><span class="nx-wt">` +
    `<span class="nx-wtt">${esc(vaultDisplayName(file))}</span>` +
    `<span class="nx-wtm">${esc(mmdd(file.updatedAt))}</span></span>` +
    `<span class="nx-gmeta">${meta.map((part) => esc(part)).join(" · ")}</span>` +
    (tags.length === 0
      ? ""
      : `<span class="nx-gmeta">${tags.map((tag) => esc(tag)).join(" · ")}</span>`) +
    `</span><span class="nx-file-more">•••</span></button>`
  );
}

function pager(query: FileQuery, total: number, base: string, lang: Lang): string {
  const size = query.size;
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages <= 1) {
    return total === 0
      ? ""
      : `<p class="nx-wfoot">${esc(tr(lang, "files.count", { n: total }))}</p>`;
  }
  // Paging drops the chosen file: the row it named is not on the page being opened, and a link that kept it would make the
  // list markup depend on the selection, which the module's in-place patch reads as "another list, rebuild it".
  const link = (label: string, page: number) =>
    `<a href="${esc(fileLink(base, query, { page, file: "" }))}">${esc(label)}</a>`;
  const parts = [esc(tr(lang, "files.count", { n: total }))];
  if (query.page > 1) {
    parts.push(link(tr(lang, "pager.prev"), query.page - 1));
  }
  parts.push(`<span class="cur">${query.page} / ${pages}</span>`);
  if (query.page < pages) {
    parts.push(link(tr(lang, "pager.next"), query.page + 1));
  }
  return `<p class="nx-wfoot">${parts.join(" ")}</p>`;
}

function listPane(data: FilesPageData, lang: Lang, actions: boolean, base: string): string {
  const counts = tabCounts(data.stats);
  const tags = FILE_TABS.map((tab) => {
    const on = data.query.tab === tab ? ' class="on"' : "";
    const href = fileLink(base, data.query, { tab, page: 1, file: "" });
    return `<a${on} href="${esc(href)}">${esc(tr(lang, TAB_LABEL[tab]))}<span class="nx-n">${counts[tab]}</span></a>`;
  }).join("");
  // Uploading changes the vault; searching it does not, so the search stays on a read-only console.
  const upload =
    `<div class="nx-lh-actions">` +
    (actions
      ? marker("file-new", undefined, "nx-ib", esc(tr(lang, "btn.upload"))) +
        marker("file-import", undefined, "nx-ib", esc(tr(lang, "btn.importPath")))
      : "") +
    marker("file-search", undefined, "nx-ib", esc(tr(lang, "btn.searchContent"))) +
    `</div>`;
  const body =
    data.files.length === 0
      ? `<p class="nx-wempty">${esc(tr(lang, "files.noMatch"))}</p>`
      : data.files.map((file) => row(file, data, lang)).join("");
  const inboxNote =
    data.query.tab === "inbox"
      ? `<p class="nx-file-note">${esc(tr(lang, "files.inbox.keep"))}</p>`
      : "";
  return (
    `<div class="nx-wlist"><div class="nx-lh"><div class="nx-lh-head"><h1>${esc(tr(lang, "nav.rail.library"))}</h1>${upload}</div>` +
    `<p class="nx-hello">${esc(
      tr(lang, "files.usage", {
        files: counts.all + counts.trash + counts.damaged,
        used: formatBytes(data.stats.objectBytes),
        reserved: formatBytes(data.stats.reservedBytes),
      }),
    )}</p><div class="nx-filebar-slot"></div></div>` +
    `<div class="nx-seg">${tags}</div>` +
    `<div class="nx-file-note-slot">${inboxNote}</div>` +
    `<div class="nx-rows">${body}${pager(data.query, data.total, base, lang)}</div></div>`
  );
}

export function renderFilesPage(data: FilesPageData, options: FilesPageOptions = {}): string {
  return `<div class="nx-works nx-files nx-auto">${listPane(data, options.lang ?? DEFAULT_LANG, options.actions === true, options.basePath ?? "nexus-nav:")}</div>`;
}
