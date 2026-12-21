import type { PlanBody, ScheduleRecord } from "../schedule/types.js";
import type { CheckBrief } from "./schedule-check-ledger.js";
import type { WorkCommon, Row } from "./work-ledger-common.js";

export function manualRestriction(
  { one }: WorkCommon,
  s: ScheduleRecord,
  plan: PlanBody | undefined,
  now: number,
) {
  const limits = [...(plan?.limits ?? []), ...(plan?.wontDo ?? []), s.purpose];
  if (
    limits.some((text) =>
      /禁止手动检查|不允许额外检查|仅按计划检查|scheduled checks only|no manual checks/i.test(text),
    ) ||
    (s.nextDueAt != null &&
      now < s.nextDueAt &&
      limits.some((text) =>
        /(?:不得|禁止|不允许|不能|不要|不可)提前(?:执行|检查)|do not check early|not before the scheduled time/i.test(
          text,
        ),
      ))
  ) {
    return "scheduled_only" as const;
  }
  if (
    s.ownerType === "commitment" &&
    !one("SELECT 1 FROM commitments WHERE owner_id = ? AND id = ?", s.ownerId, s.ownerRef)
  ) {
    return "source_missing" as const;
  }
  return undefined;
}

export function checkBrief(
  { one }: WorkCommon,
  owner: string,
  row: Row,
  s: ScheduleRecord,
): CheckBrief {
  const plan = s.planId
    ? one("SELECT plan_json FROM delegation_plans WHERE owner_id = ? AND id = ?", owner, s.planId)
    : undefined;
  const body = ((): PlanBody => {
    try {
      return JSON.parse(String(plan?.plan_json ?? "{}")) as PlanBody;
    } catch {
      return {};
    }
  })();
  let commitmentStatus: string | undefined;
  let ownerText: string | null = null;
  if (s.ownerType === "commitment") {
    const cm = one(
      "SELECT requirement_text, lifecycle, communication_state, acceptance_state, verification, revision FROM commitments WHERE owner_id = ? AND id = ?",
      owner,
      s.ownerRef,
    );
    if (cm) {
      commitmentStatus = `lifecycle=${cm.lifecycle}, communication=${cm.communication_state}, acceptance=${cm.acceptance_state}, verification=${cm.verification}, revision=${cm.revision}`;
    }
    ownerText = cm ? String(cm.requirement_text) : null;
  }
  const evidence = one(
    "SELECT expected_evidence_json FROM schedules WHERE owner_id = ? AND id = ?",
    owner,
    s.id,
  );
  const expectedEvidence = ((): unknown => {
    try {
      return evidence?.expected_evidence_json
        ? JSON.parse(String(evidence.expected_evidence_json))
        : null;
    } catch {
      return null;
    }
  })();
  const list = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  return {
    triggerId: String(row.id),
    scheduleId: s.id,
    taskId: String(row.task_id),
    purpose: s.purpose,
    ownerType: s.ownerType,
    ownerRef: s.ownerRef,
    ownerText,
    commitmentStatus,
    expectedEvidence,
    // This check's own boundary first; only a schedule with no snapshot of its own inherits the plan's.
    sources: s.sources.length > 0 ? s.sources : list(body.sources),
    wontDo: list(body.wontDo),
    limits: list(body.limits),
    plannedAt: Number(row.planned_at),
    source: String(row.source),
  };
}
