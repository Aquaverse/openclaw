import { tr } from "../src/i18n.js";
import type { TaskRecord } from "../src/store/types.js";
import type { ActionContext } from "./actions.ts";
import { openDialog } from "./dialog.ts";
import { field, note } from "./goal-dom.ts";

export function handleWorkInput(
  ctx: ActionContext,
  taskId: string,
  action: "work-input" | "work-source" | "work-handled" | "work-cancel-input",
) {
  const sourceOnly = action === "work-source";
  const work = ctx.model().work;
  const input = (sourceOnly ? (work?.sources ?? work?.inputs) : work?.inputs)?.find(
    (entry) => entry.taskId === taskId,
  );
  const { sessions, lang } = ctx;
  const changed = tr(lang, "work.input.changed");
  const missing = tr(lang, "work.input.missing");
  if (!work || !input || input.taskId !== taskId || (!sourceOnly && !ctx.canWrite)) {
    ctx.changed({ ok: false, text: changed });
    return;
  }
  const current = () => {
    const selected = ctx.model().work;
    const active = (sourceOnly ? (selected?.sources ?? selected?.inputs) : selected?.inputs)?.find(
      (entry) => entry.taskId === taskId,
    );
    return (
      !ctx.signal.aborted &&
      selected?.id === work.id &&
      active?.ownerId === input.ownerId &&
      active.updatedAt === input.updatedAt &&
      active.question === input.question
    );
  };
  const settle = async (choice: "answer_input" | "handled_input" | "cancel_input") => {
    const reply = await ctx
      .request<{ outcome: string }>("nexus.work.control", {
        workId: work.id,
        scopeId: taskId,
        ownerId: input.ownerId,
        expectedUpdatedAt: input.updatedAt,
        action: choice,
      })
      .catch(() => null);
    return reply?.outcome === "input_resolved" || reply?.outcome === "ended";
  };
  const confirm = (handled: boolean) => {
    const label = tr(lang, handled ? "work.input.handled" : "work.input.cancel");
    openDialog({
      parent: ctx.parent,
      signal: ctx.signal,
      redact: ctx.redact,
      title: label,
      cancelLabel: tr(lang, "btn.cancel"),
      build(body) {
        note(body, input.title);
        note(body, tr(lang, handled ? "work.input.handledHint" : "work.input.cancelHint"));
      },
      actions: [
        {
          label,
          tone: handled ? "primary" : "danger",
          async run() {
            if (
              !current() ||
              !ctx.canWrite ||
              !(await settle(handled ? "handled_input" : "cancel_input"))
            ) {
              throw new Error(changed);
            }
            ctx.changed({ ok: true, text: tr(lang, "work.input.closed") });
          },
        },
      ],
    });
  };
  if (action === "work-handled" || action === "work-cancel-input") {
    return confirm(action === "work-handled");
  }
  if (!sessions) {
    ctx.changed({ ok: false, text: missing });
    return;
  }
  const resolve = async () => {
    if (!current()) {
      throw new Error(changed);
    }
    const detail = await ctx
      .request<{
        task: TaskRecord;
        workId?: string;
        pendingDecisions?: unknown[];
        readyExecutions?: unknown[];
      }>("nexus.task.get", { taskId })
      .catch(() => null);
    if (
      !detail ||
      detail.workId !== work.id ||
      detail.task.id !== taskId ||
      detail.task.ownerId !== input.ownerId ||
      (!sourceOnly &&
        (detail.task.status !== "clarifying" ||
          (detail.task.summary?.trim() ?? "") !== input.question ||
          detail.task.updatedAt !== input.updatedAt ||
          detail.readyExecutions?.length ||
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
            const reply = box.value
              .trim()
              .replace(/[。！!.]+$/u, "")
              .trim();
            // Standalone closure requests require confirmation, never infer intent from stored summaries.
            if (
              /^(?:不发送了|不发了|不用发了|取消任务|不再需要|不要再发了|cancel|no longer needed|do not send|don't send)$/iu.test(
                reply,
              )
            ) {
              confirm(false);
              return;
            }
            if (
              /^(?:我已处理|已处理|我已经处理了|已完成|already handled|i handled it)$/iu.test(reply)
            ) {
              confirm(true);
              return;
            }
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
            // Once accepted, never offer to resend chat on a bookkeeping error.
            if (current()) {
              const settled = await settle("answer_input");
              if (
                !ctx.signal.aborted &&
                ctx.model().work?.id === work.id &&
                ctx.model().work?.ownerId === work.ownerId
              ) {
                ctx.changed({ ok: settled, text: settled ? "" : tr(lang, "work.input.accepted") });
                if (settled) {
                  sessions.open({ sessionKey });
                }
              }
            }
          } finally {
            box.readOnly = false;
          }
        },
      },
    ],
  });
}
