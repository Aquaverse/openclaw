import type { AutomationResult } from "../infra/agent-run-registry.types.js";
import type { ScheduledCheck } from "./scheduled-query.js";

// Read only the saved task. The unattended preamble, previous summaries and
// scratch may themselves contain NO_REPLY and are never notification policy.
export function cronNoChangeNotice(
  check: ScheduledCheck | undefined,
  jobName: string,
  result: AutomationResult | undefined,
): string | undefined {
  if (!check || jobName === "heartbeat-main" || result?.outcome !== "no_change") {
    return;
  }
  const goal = check.goal;
  // A destination restriction ("only send to me") is not a change filter.
  const changeOnly =
    /(?:仅在|只在|只有|仅当).{0,20}(?:变化|更新|变更|新增|异常).{0,12}(?:通知|提醒|汇报|推送|发送)|(?:有变化|有更新|有新增)才(?:通知|提醒|汇报|推送|发送)/u.test(
      goal,
    ) ||
    /\b(?:only (?:notify|alert|report|message|reply|send)\b.{0,30}(?:if|when|on)|(?:notify|alert|report|message|reply|send)\b.{0,20}only (?:if|when|on))\b.{0,45}\b(?:new|changes?|changed|updates?|different|differences?|issues?|alerts?)\b/iu.test(
      goal,
    );
  const skipUnchanged =
    /(?:无|没(?:有)?|未有)(?:任何|新)?(?:变化|变更|更新|新增|消息|进展|结果).{0,15}(?:静默|沉默|免打扰|不(?:用|要|必|需|需要|再)?(?:发|推|回|通|提|打扰|汇报|报告))/u.test(
      goal,
    ) ||
    /\b(?:stay quiet|remain silent|stay silent|keep quiet|do not notify|don't notify|no notifications?|no reply|skip notification|don't send|do not send)\b|\bnur bei (?:Änderungen|Neuigkeiten)|keine Benachrichtigung/iu.test(
      goal,
    );
  if (changeOnly || skipUnchanged || /\b(?:NO_REPLY|HEARTBEAT_OK)\b/iu.test(goal)) {
    return;
  }
  if (result.summary && result.summary !== "NO_REPLY") {
    return result.summary;
  }
  if (/\p{Script=Han}/u.test(goal)) {
    return "检查完成，未发现变化。";
  }
  if (/\b(?:prüfe|überprüfe|kontrolliere|änderungen)\b/iu.test(goal)) {
    return "Prüfung abgeschlossen. Keine Änderungen.";
  }
  return "Check complete. No changes.";
}
