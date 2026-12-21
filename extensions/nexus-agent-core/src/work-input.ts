import { tr, type Lang } from "./i18n.js";
import type { WorkView } from "./store/work-facts.js";
import { marker } from "./ui-kit.js";
import { esc } from "./ui-render.js";

export type WorkInput = {
  taskId: string;
  ownerId: string;
  updatedAt?: number;
  question: string;
  title: string;
};

export function workInputs(view: WorkView): WorkInput[] {
  const { primary, nextStep } = view.state;
  if (view.terminal || view.work.lifecycle !== "live") {
    return [];
  }
  return view.tasks.flatMap((task) => {
    if (task.superseded) {
      return [];
    }
    const question =
      task.question === undefined ? (task.summary?.trim() ?? "") : (task.question ?? "");
    // New and imported tasks may both start in clarifying with no question.
    // They accept context without counting as a request for user input.
    const optional =
      primary === "in_progress" &&
      nextStep.kind === "none" &&
      task.status === "clarifying" &&
      task.phase === "running" &&
      !question;
    const requested =
      primary === "needs_you" &&
      nextStep.kind === "provide_input" &&
      nextStep.objectId === task.id &&
      task.phase === "waiting_input" &&
      question;
    return optional || requested
      ? [
          {
            taskId: task.id,
            ownerId: view.work.ownerId,
            updatedAt: task.updatedAt,
            question,
            title: task.title,
          },
        ]
      : [];
  });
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
        writable
          ? marker("work-handled", input.taskId, "nx-btn", esc(tr(lang, "work.input.handled")))
          : "",
        writable
          ? marker("work-cancel-input", input.taskId, "nx-btn", esc(tr(lang, "work.input.cancel")))
          : "",
        marker("work-source", input.taskId, "nx-btn", esc(tr(lang, "work.input.source"))),
      ].join("")
    : "";
  return `<div class="nx-ask"><p class="nx-lab">${esc(tr(lang, needsInput ? "work.ask.input" : input ? "work.input.optional" : "work.ask.other"))}</p><p class="nx-askt">${esc(text)}</p>${buttons ? `<div class="nx-acts">${buttons}</div>` : ""}</div>`;
}
