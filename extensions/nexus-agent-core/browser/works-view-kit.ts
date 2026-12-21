import assert from "node:assert/strict";
import type { ControlUiHost, ControlUiViewContext } from "openclaw/plugin-sdk/control-ui";
import { afterEach } from "vitest";
import { createNexusPage } from "./page.ts";

const NOW = Date.now();

const work = (id: string, over: Record<string, unknown> = {}) => ({
  work: {
    ownerId: "o",
    id,
    title: `工作 ${id}`,
    requestText: null,
    outcomeText: null,
    migratedOutcome: null,
    hidden: false,
    revision: 2,
    lifecycle: "live",
    createdAt: NOW - 1000,
    updatedAt: NOW - 1000,
  },
  state: {
    primary: "in_progress",
    flags: [],
    reasons: [],
    nextStep: { kind: "none" },
    evaluationVersion: 1,
  },
  goalId: null,
  tasks: [{ id: "t1", title: "查航班", status: "running", phase: "running", superseded: false }],
  openPrerequisites: 0,
  outcome: null,
  terminal: null,
  ...over,
});

type Reply = unknown;
type Calls = Array<{ method: string; params: Record<string, unknown> | undefined }>;

function mount(
  props: Record<string, string>,
  replies: Record<string, Reply> = {},
  options: { canWrite?: boolean; works?: boolean; pageId?: string } = {},
) {
  const calls: Calls = [];
  const opened: Array<{ id: string; params?: Record<string, string> }> = [];
  const events = new Map<string, () => void>();
  const list = [
    work("w1", {
      state: {
        primary: "needs_you",
        flags: [],
        reasons: [],
        nextStep: { kind: "decide", objectKind: "decision", objectId: "d" },
        evaluationVersion: 1,
      },
    }),
    work("w2"),
  ];
  const served: Record<string, Reply> = {
    "nexus.work.counts": (params?: Record<string, unknown>) =>
      // A search is counted over what it finds only; the account's own numbers are the greeting's.
      params?.keyword
        ? {
            total: 1,
            counts: { done: 0, ended_incomplete: 0, needs_you: 0, blocked: 0, in_progress: 1 },
            hiddenCount: 0,
          }
        : {
            total: 2,
            counts: { done: 0, ended_incomplete: 0, needs_you: 1, blocked: 0, in_progress: 1 },
            hiddenCount: 0,
          },
    "nexus.work.list": { works: list, total: 2, offset: 0 },
    "nexus.work.get": (params?: Record<string, unknown>) => ({
      ...(list.find((entry) => entry.work.id === params?.workId) ?? work(String(params?.workId))),
      links: [],
      events: [],
      controls: [],
    }),
    "nexus.task.list": { tasks: [], total: 0 },
    "nexus.decision.list": { decisions: [] },
    ...replies,
  };
  const request = async (method: string, params?: Record<string, unknown>) => {
    calls.push({ method, params });
    if (options.works === false && method.startsWith("nexus.work.")) {
      throw new Error(`unknown method ${method}`);
    }
    const raw = served[method];
    const reply =
      typeof raw === "function" ? (raw as (p?: Record<string, unknown>) => unknown)(params) : raw;
    if (reply instanceof Error) {
      throw reply;
    }
    if (reply === undefined) {
      throw new Error(`unknown method ${method}`);
    }
    return reply;
  };
  // jsdom's IntersectionObserver (when present) reports every element as visible, so leaving the real one in would load
  // every page during the first flush. The stub stays quiet; a test fires it through the returned `watchers`.
  const watchers: Array<{ fire: () => void }> = [];

  globalThis.IntersectionObserver = class {
    constructor(private readonly callback: IntersectionObserverCallback) {
      watchers.push({
        fire: () =>
          this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as never),
      });
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;

  const host = {
    request,
    sessions: {
      normalizeKey: (key: string) => key,
      open: ({ sessionKey }: { sessionKey: string }) => opened.push({ id: sessionKey }),
    },
    locale: "zh-CN",
    connection: { connected: true, canWrite: options.canWrite !== false },
    redact: (text: string) => text,
    subscribe: () => () => {},
    onEvent: (name: string, handler: () => void) => {
      events.set(name, handler);
      return () => events.delete(name);
    },
    navigation: {
      pageHref: (target: { id: string; params?: Record<string, string> }) =>
        `/plugin?id=${target.id}&${new URLSearchParams(target.params).toString()}`,
      openPage: (target: { id: string; params?: Record<string, string> }) => opened.push(target),
    },
  } as unknown as ControlUiHost;
  const abort = new AbortController();
  const container = document.createElement("div");
  document.body.append(container);
  const context = {
    host,
    signal: abort.signal,
    props,
    presented: true,
    mountDefault: () => () => {},
  } as unknown as ControlUiViewContext;
  const handle = createNexusPage(options.pageId)(container, context);
  return { container, calls, opened, events, handle, context, watchers };
}

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
const flush = async (rounds = 6) => {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};
const observerRestore = globalThis.IntersectionObserver;
const q = (container: HTMLElement, selector: string) =>
  container.querySelector<HTMLElement>(selector);
const click = (container: HTMLElement, selector: string) => {
  const el = q(container, selector);
  assert.ok(el, `missing ${selector}`);
  el.click();
};
const dialogButton = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>(".nx-dialog button")].find(
    (b) => b.textContent === text,
  );

afterEach(() => {
  globalThis.IntersectionObserver = observerRestore;
  document.body.replaceChildren();
});

export { NOW, work, mount, flush, q, click, dialogButton, wait };
