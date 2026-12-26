import { it, expect } from "vitest";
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
