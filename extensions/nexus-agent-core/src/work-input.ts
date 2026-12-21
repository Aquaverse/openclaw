import { tr, type Lang } from "./i18n.js";
import type { WorkView } from "./store/work-facts.js";
import { marker } from "./ui-kit.js";
import { esc } from "./ui-render.js";

export type WorkInput = { taskId: string; ownerId: string; question: string };

export function workInput(view: WorkView): WorkInput | undefined {
  const step = view.state.nextStep;
  if (view.state.primary !== "needs_you" || step.kind !== "provide_input") {
    return;
  }
  const task = view.tasks.find(
    (t) => t.id === step.objectId && !t.superseded && t.phase === "waiting_input",
  );
  const question = task?.summary?.trim();
  return task && question ? { taskId: task.id, ownerId: view.work.ownerId, question } : undefined;
}

export function renderInputCard(
  lang: Lang,
  text: string,
  input: WorkInput | undefined,
  writable: boolean,
  needsInput: boolean,
) {
  const buttons = input
    ? [
        writable
          ? marker("work-input", input.taskId, "nx-pb", esc(tr(lang, "work.input.reply")))
          : "",
        marker("work-source", input.taskId, "nx-btn", esc(tr(lang, "work.input.source"))),
      ].join("")
    : "";
  return `<div class="nx-ask"><p class="nx-lab">${esc(tr(lang, needsInput ? "work.ask.input" : "work.ask.other"))}</p><p class="nx-askt">${esc(text)}</p>${buttons ? `<div class="nx-acts">${buttons}</div>` : ""}</div>`;
}
