import { i18n } from "../../i18n/index.ts";
import { showToast } from "../toast.ts";
import type { Runtime } from "./inventory-connection.ts";

// Only the authenticated Gateway's user-run events qualify. Never replay history,
// infer delivery from model success, or send another message to an external destination.
export function notifyCronResult(runtime: Runtime, previous: Runtime | undefined) {
  const { job, runAtMs, status, completionStatus } = runtime;
  const last = previous?.notice;
  if (
    runtime.action !== "finished" ||
    runtime.userAutomation !== true ||
    typeof runAtMs !== "number" ||
    !Number.isFinite(runAtMs) ||
    (last && runAtMs <= last.at) ||
    job.state.lastRunAtMs !== runAtMs ||
    (status !== "error" && status !== "ok")
  ) {
    return last;
  }
  const locale = i18n.getLocale();
  const copy = (zh: string, en: string, de: string) =>
    locale.startsWith("zh") ? zh : locale === "de" ? de : en;
  const result = runtime.result?.outcome;
  const blocked = result === "blocked" || result === "needs_attention";
  const deliveryProblem = completionStatus === "failed" || completionStatus === "unknown";
  const failed = status === "error" || blocked || deliveryProblem;
  if (
    failed ||
    (last?.failed && completionStatus === "succeeded" && !runtime.deliverySuppressionReason)
  ) {
    const label =
      status === "error"
        ? copy("执行失败", "Run failed", "Ausführung fehlgeschlagen")
        : blocked
          ? copy("需要处理", "Needs attention", "Handlungsbedarf")
          : deliveryProblem
            ? copy("投递未确认", "Delivery unconfirmed", "Zustellung unbestätigt")
            : copy("已恢复执行", "Run recovered", "Ausführung wieder erfolgreich");
    showToast({
      message: job.name + " · " + label,
      severity: status === "error" ? "error" : failed ? "warning" : "success",
      placement: "top-right",
      description: failed
        ? copy(
            "请在自动化的活动历史中查看原因，重试前先核对已完成的操作。",
            "Review the cause in automation history and check completed actions before retrying.",
            "Verlauf und bereits ausgeführte Aktionen vor einem erneuten Versuch prüfen.",
          )
        : undefined,
    });
  }
  return { at: runAtMs, failed };
}
