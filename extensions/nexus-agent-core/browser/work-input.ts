import { tr } from "../src/i18n.js";
import type { TaskRecord } from "../src/store/types.js";
import type { ActionContext } from "./actions.ts";
import { openDialog } from "./dialog.ts";
import { field, note } from "./goal-dom.ts";

export function handleWorkInput(ctx: ActionContext, taskId: string, sourceOnly: boolean) {
  const work = ctx.model().work;
  const input = work?.inputs.find((entry) => entry.taskId === taskId);
  const { sessions, lang } = ctx;
  const changed = tr(lang, "work.input.changed");
  const missing = tr(lang, "work.input.missing");
  if (!work || !input || input.taskId !== taskId || (!sourceOnly && !ctx.canWrite)) {
    ctx.changed({ ok: false, text: changed });
    return;
  }
  if (!sessions) {
    ctx.changed({ ok: false, text: missing });
    return;
  }
  const current = () => {
    const selected = ctx.model().work;
    const active = selected?.inputs.find((entry) => entry.taskId === taskId);
    return (
      !ctx.signal.aborted &&
      selected?.id === work.id &&
      active?.ownerId === input.ownerId &&
      active.question === input.question
    );
  };
  const resolve = async () => {
    if (!current()) {
      throw new Error(changed);
    }
    const detail = await ctx
      .request<{ task: TaskRecord; workId?: string; pendingDecisions?: unknown[] }>(
        "nexus.task.get",
        { taskId },
      )
      .catch(() => null);
    if (
      !detail ||
      detail.workId !== work.id ||
      detail.task.id !== taskId ||
      detail.task.ownerId !== input.ownerId ||
      (!sourceOnly &&
        (detail.task.status !== "clarifying" ||
          (detail.task.summary?.trim() ?? "") !== input.question ||
          detail.pendingDecisions?.length))
    ) {
      throw new Error(changed);
    }
    const key = detail.task.originSessionKey?.trim();
    if (!key || key === "(no-session)") {
      throw new Error(missing);
    }
    const result = await ctx
      .request<{ ok: boolean; key?: string }>("sessions.resolve", { key, allowMissing: true })
      .catch(() => null);
    if (
      !result?.ok ||
      !result.key ||
      sessions.normalizeKey(result.key) !== sessions.normalizeKey(key)
    ) {
      throw new Error(missing);
    }
    if (!current()) {
      throw new Error(changed);
    }
    return result.key;
  };
  if (sourceOnly) {
    void resolve()
      .then((sessionKey) => sessions.open({ sessionKey }))
      .catch((error) => {
        if (current()) {
          ctx.changed({ ok: false, text: error instanceof Error ? error.message : missing });
        }
      });
    return;
  }
  const box = document.createElement("textarea");
  box.rows = 5;
  let idempotencyKey: string | undefined;
  openDialog({
    parent: ctx.parent,
    signal: ctx.signal,
    redact: ctx.redact,
    title: tr(lang, "work.input.reply"),
    cancelLabel: tr(lang, "btn.cancel"),
    build(body, refresh) {
      body.classList.add("nx-work-input");
      note(body, input.question ? work.title : input.title);
      body.append(field(input.question || tr(lang, "work.input.reply"), box));
      note(body, tr(lang, "work.input.hint"));
      box.addEventListener("input", () => {
        idempotencyKey = undefined;
        refresh();
      });
    },
    actions: [
      {
        label: tr(lang, "work.input.submit"),
        enabled: () => Boolean(box.value.trim()),
        async run() {
          box.readOnly = true;
          try {
            const sessionKey = await resolve();
            const message = tr(lang, "work.input.message", { taskId, reply: box.value.trim() });
            idempotencyKey ??=
              crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join("-");
            const result = await ctx
              .request<{ status: string }>("chat.send", {
                sessionKey,
                message,
                idempotencyKey,
                deliver: false,
              })
              .catch(() => null);
            if (!result || !["started", "in_flight", "accepted", "ok"].includes(result.status)) {
              throw new Error(tr(lang, "work.input.failed"));
            }
            if (current()) {
              ctx.changed({ ok: true, text: "" });
              sessions.open({ sessionKey });
            }
          } finally {
            box.readOnly = false;
          }
        },
      },
    ],
  });
}
