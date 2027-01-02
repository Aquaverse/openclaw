import { it, expect } from "vitest";
import { cronModelTimeout } from "../../../src/shared/cron-model-timeout.js";
import { formatRunFailure } from "./service-failure.ts";

it("distinguishes historical unverified lookups from failures and preserves actual blockers", () => {
  const old =
    "Scheduled check blocked: no verified current-run lookup (github). Check access and run history before retrying.";
  const failed =
    "Scheduled check failed: incomplete or failed lookup (mail, sheets). Check access and run history before retrying.";
  expect(formatRunFailure(old, "zh-CN")).toContain("未能验证查询结果（GitHub）");
  expect(formatRunFailure(failed, "zh-CN")).toContain("查询失败或结果不完整（邮箱、Google 表格）");
  expect(formatRunFailure(failed, "de")).toContain("Abfrage fehlgeschlagen");
  expect(formatRunFailure(old, "en")).toBe(old);
  expect(formatRunFailure("连接重置，未更新基线。", "zh")).toBe("连接重置，未更新基线。");
});

it("explains model access without suggesting privacy changes or new credentials", () => {
  const notice =
    "⚠️ This account cannot use the selected model. Refresh the model list and select an available model, or ask your administrator for access.";
  expect(formatRunFailure(notice, "zh-CN")).toContain("当前账号无权使用所选模型");
  expect(formatRunFailure(notice, "en")).toContain("Refresh the model list");
});

it("distinguishes skipped and exhausted requests and keeps historical 504s actionable", () => {
  expect(formatRunFailure(cronModelTimeout.unsafe, "zh-CN")).toContain("跳过自动重试");
  expect(formatRunFailure(cronModelTimeout.exhausted, "zh")).toContain("已重试一次");
  expect(formatRunFailure(cronModelTimeout.exhausted, "de")).toContain("erneuter Versuch");
  expect(formatRunFailure(cronModelTimeout.deferred, "en")).toBe(cronModelTimeout.deferred);
  expect(formatRunFailure("HTTP 504 Gateway Timeout", "zh")).toContain("504");
  expect(formatRunFailure("Automation not found", "zh")).toContain("创建任务的对话");
});

it("distinguishes interrupted, idle, and uncertain runs without discarding recorded budgets", () => {
  expect(formatRunFailure("cron: job interrupted by gateway restart", "zh-CN")).toContain("重启");
  expect(formatRunFailure("cron: job execution timed out", "zh")).toContain("执行超时");
  expect(
    formatRunFailure("cron: isolated agent setup timed out before runner start", "de"),
  ).toContain("Vorbereitung");
  expect(formatRunFailure("LLM idle timeout (900s): no model progress", "zh")).toContain("900 秒");
  expect(
    formatRunFailure(
      "Tool execution timed out with an unknown outcome. Check the current state before repeating the operation.",
      "zh",
    ),
  ).toContain("结果未知");
  expect(
    formatRunFailure("cron: job execution timed out (last phase: agent-turn)", "zh"),
  ).toContain("agent-turn");
  const normal = "Report: model idle timeout was resolved yesterday";
  expect(formatRunFailure(normal, "en")).toBe(normal);
});

it("makes write uncertainty distinct from failed reads", () => {
  expect(
    formatRunFailure(
      "Scheduled check blocked: unverified write (sheets). Check the affected rows before retrying.",
      "zh-CN",
    ),
  ).toContain("避免重复写入");
});

it("distinguishes attachment checks, limits and actual policy decisions", () => {
  expect(formatRunFailure("LLM request rejected: too\\_many\\_parts", "zh-CN")).toContain(
    "分批发送",
  );
  expect(
    formatRunFailure("503 attachment_analysis_failed; Retry-After: 3 seconds", "zh-CN"),
  ).toContain("附件隐私检查未能完成");
  expect(formatRunFailure("503 privacy_detector_unavailable", "zh-CN")).toContain(
    "隐私检测服务暂时不可用",
  );
  expect(formatRunFailure("403 privacy_blocked", "zh-CN")).toContain("敏感信息");
  expect(formatRunFailure("503 Service Unavailable", "zh-CN")).not.toContain("附件");
  expect(formatRunFailure("422 attachment_analysis_failed", "zh-CN")).not.toContain("隐私检查");
});

it("distinguishes a timeout after sleep from an ordinary model timeout", () => {
  const error = "cron: job execution timed out (last phase: model-call-started)";
  const wake = error + "; desktop wake detected during model request";
  expect(formatRunFailure(wake, "zh-CN")).toContain("休眠");
  expect(formatRunFailure(wake, "zh-TW")).toContain("重試前");
  expect(
    formatRunFailure(wake + "; this job reached its saved 3-second timeout.", "zh-CN"),
  ).toContain("避免重复");
  expect(formatRunFailure(wake, "en")).toContain("sleep");
  expect(formatRunFailure(wake, "de")).toContain("Ruhezustand");
  expect(formatRunFailure(error, "zh-CN")).not.toContain("休眠");
});
