import type { TaskRecord } from "../store/types.js";
// Require an instant: the workstation's local time zone may differ from the creator's.
export function taskDeadline(value: unknown): number | null {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    )
  ) {
    return null;
  }
  const time = Date.parse(value);
  const date = value.slice(0, 10);
  return Number.isFinite(time) && new Date(date).toISOString().startsWith(date) ? time : null;
}

function progressReceipt(goal: unknown, entities: unknown) {
  const deadline =
    goal && typeof goal === "object" && "deadline" in goal ? goal.deadline : undefined;
  const deadlineAt = taskDeadline(deadline);
  const notices = [];
  if (deadlineAt === null) {
    notices.push(
      deadline !== undefined || (entities && typeof entities === "object" && "deadline" in entities)
        ? "Deadline not applied. Use goal.deadline with an ISO timestamp including time zone."
        : "No task deadline set. Dates in descriptive text do not set a deadline.",
    );
  }
  if (goal && typeof goal === "object" && "steps" in goal) {
    notices.push(
      "goal.steps is descriptive only. It creates no executable steps or blocked state. Verify work status before reporting it.",
    );
  }
  return { deadlineAt, ...(notices.length ? { notice: notices.join(" ") } : {}) };
}

export function taskView(task: TaskRecord) {
  return {
    taskId: task.id,
    kind: task.kind,
    title: task.title,
    status: task.status,
    goal: task.goal,
    ...progressReceipt(task.goal, task.entities),
    entities: task.entities,
    summary: task.summary,
    revision: task.revision,
    riskCeiling: task.riskCeiling,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}
