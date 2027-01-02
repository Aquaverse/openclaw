import type { ControlUiHost, ControlUiViewContext } from "openclaw/plugin-sdk/control-ui";
import { vi, beforeEach, afterEach } from "vitest";
import type { VaultFileRecord } from "../src/store/vault-types.js";
import type { ActionContext } from "./actions.ts";
import { fileVersionsDialog, versionsSection, linksSection } from "./file-parts.ts";
import { fileReplaceDialog } from "./file-replace.ts";
import { toBase64 } from "./files-view.ts";
import { createNexusPage } from "./page.ts";

export const disposers: Array<() => void> = [];
export const file = (overrides: Record<string, unknown> = {}) => ({
  id: "F1ABC",
  objectId: "O1",
  displayName: "<b>notes</b>.txt",
  folder: "Taxes",
  collection: "vault",
  state: "active",
  source: "upload",
  sourceRef: null,
  sensitivity: "normal",
  sensitivityBy: "user",
  importedBy: "operator:console",
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  trashedAt: null,
  expiresAt: null,
  size: 5,
  mime: "text/plain",
  contentHash: "sha256:abc",
  versionCount: 1,
  pinnedAt: null,
  favorite: false,
  lastOpenedAt: null,
  ...overrides,
});

const STATS = { files: { "vault:active": 1 }, objectBytes: 5, reservedBytes: 0, objects: 1 };

export function fixture(
  data: {
    files?: unknown[];
    fail?: Record<string, string>;
    vault?: boolean;
    shared?: string[];
    share?: (action: unknown) => unknown;
    extraction?: Record<string, unknown>;
    search?: unknown;
    text?: unknown;
    /** The version list and the task links of the (single) file. */
    versions?: unknown[];
    /** Answers nexus.vault.read (the default serves "hello"). */
    read?: (params: Record<string, unknown> | undefined) => unknown;
    links?: { total?: number; links: unknown[] };
    /** Answers nexus.vault.replace (the default reports a new version 2). */
    replace?: unknown;
    /** Answers nexus.vault.list itself (for paging); the default is one page holding `files`. */
    list?: (params: Record<string, unknown> | undefined) => { items: unknown[]; total: number };
  },
  props: Record<string, string>,
  canWrite = true,
  locale?: string,
) {
  const opened: Array<{ id: string; params: Record<string, unknown> }> = [];
  const calls: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    calls.push({ method, params });
    if (data.fail?.[method]) {
      const error = new Error(data.fail[method]) as Error & { details?: unknown };
      if (method === "nexus.vault.importPath") {
        error.details = { reason: data.fail[method] };
      }
      throw error;
    }
    if (data.vault === false && method.startsWith("nexus.vault.")) {
      throw new Error(`unknown method ${method}`);
    }
    switch (method) {
      case "nexus.task.list":
        return { tasks: [] };
      case "nexus.decision.list":
        return { decisions: [] };
      case "nexus.shares.manage":
        return { items: data.shared?.map((source) => ({ source })) ?? [] };
      case "nexus.vault.share":
        return data.share?.(params?.action) ?? { available: false };
      case "nexus.vault.stats":
        return STATS;
      case "nexus.vault.get": {
        const chosen = (data.files ?? [file()])[0] as Record<string, unknown>;
        return {
          file: chosen,
          extraction: (data.extraction?.[String(chosen.id)] as unknown) ?? null,
        };
      }
      case "nexus.goal.forFile":
        return { goals: [] };
      case "nexus.vault.list":
        return {
          ...(data.list
            ? data.list(params)
            : { items: data.files ?? [file()], total: (data.files ?? [file()]).length }),
          ...(data.extraction ? { extraction: data.extraction } : {}),
        };
      case "nexus.vault.search":
        return (
          data.search ?? {
            items: [],
            total: 0,
            mode: "fts",
            unindexed: { pending: 0, failed: 0, unsupported: 0 },
          }
        );
      case "nexus.vault.text":
        return data.text ?? { available: false, outcome: "no_text", state: "none" };
      case "nexus.vault.read":
        return data.read
          ? data.read(params)
          : { dataBase64: toBase64(new TextEncoder().encode("hello")), size: 5, eof: true };
      case "nexus.vault.versions":
        return { versions: data.versions ?? [] };
      case "nexus.vault.links":
        return data.links ?? { total: 0, links: [] };
      case "nexus.vault.upload":
        return { file: file(), deduplicated: false };
      case "nexus.vault.importPath":
        return { file: file({ displayName: "invoice.pdf" }) };
      case "nexus.vault.replace":
        return (
          data.replace ?? {
            file: file(),
            deduplicated: false,
            replaced: { seq: 2, unchanged: false },
          }
        );
      case "nexus.vault.restoreVersion":
        return { file: file(), unchanged: false, restoredFrom: 1, seq: 3 };
      case "nexus.vault.purge":
        return { outcome: "purged" };
      default:
        return { outcome: "ok" };
    }
  });
  const host = {
    request,
    connection: { connected: true, canWrite } as ControlUiHost["connection"],
    redact: (text: string) => text,
    subscribe: () => () => {},
    onEvent: () => () => {},
    ...(locale ? { locale } : {}),
    navigation: {
      pageHref: () => "/p",
      openPage: (target: { id: string; params: Record<string, unknown> }) => {
        opened.push(target);
      },
    },
  } as unknown as ControlUiHost;
  const controller = new AbortController();
  const context: ControlUiViewContext = {
    host,
    signal: controller.signal,
    props,
    presented: true,
    mountDefault: () => () => {},
  } as never;
  const container = document.createElement("div");
  document.body.append(container);
  createNexusPage()(container, context);
  disposers.push(() => controller.abort());
  const chosen = (data.files?.[0] ?? file()) as VaultFileRecord;
  const ctx: ActionContext = {
    parent: container,
    request: host.request,
    canWrite,
    signal: context.signal,
    redact: (t) => t,
    lang: "zh",
    model: () => ({ decisions: [], watches: [], preferences: [], evidence: [], files: [chosen] }),
    changed: ({ text }) => {
      const notice = container.querySelector(".nx-notice")!;
      notice.textContent = text;
    },
  };
  const section = document.createElement("div");
  const versions = () => {
    container.append(section);
    return versionsSection(ctx, chosen, section, () => {
      section.remove();
      fileVersionsDialog(ctx, chosen, () => void versions());
    });
  };
  const links = () => {
    container.append(section);
    return linksSection(ctx, chosen, section);
  };
  return {
    container,
    versions,
    links,
    section,
    replace: () => fileReplaceDialog(ctx, chosen),
    calls,
    opened,
    dialog: () => container.querySelector(".nx-dialog") as HTMLElement,
    writes: () =>
      calls.filter(
        (call) =>
          !(call.method === "nexus.shares.manage" && call.params?.action === "list") &&
          !/\.(list|stats|read|get|search|text|versions|links|counts|forFile|due)$/.test(
            call.method,
          ),
      ),
  };
}

export const flush = async () => {
  for (let index = 0; index < 12; index += 1) {
    await Promise.resolve();
  }
};
export const click = (root: ParentNode, selector: string) => {
  const el = root.querySelector<HTMLElement>(selector);
  if (!el) {
    throw new Error(`no element for ${selector}`);
  }
  el.click();
};
export const buttonByText = (root: ParentNode, text: string) =>
  Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => b.textContent === text,
  );
export const props = { view: "files", file: "F1ABC" };

export function setupFilesViewTests() {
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
}
