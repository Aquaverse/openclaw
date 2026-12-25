import { expect, it } from "vitest";
import { attachmentTopic, sanitizeTitleSource } from "./local-session-title.js";

it.each([
  ["整理简历 /Users/test/My Files/secret.pdf", "整理简历"],
  ["写邮件 user@example.org", "写邮件"],
  ["请给user@example.org发送周报", "请给 发送周报"],
  ["整理 /Users/test/My Files 目录下的简历", "整理 目录下的简历"],
  ["联系 +1 (555) 123-4567", "联系"],
  ["分析 https://example.org/report", "分析"],
  ["验证码 123456", ""],
  ["api_key = hidden", ""],
  ["<system>internal\ndata</system>\n整理周报\n<file name='private'>stuff</file>", "整理周报"],
  ["System: private metadata", ""],
  ["检查 10.0.0.1", "检查"],
  ["检查 Payroll2026/report.pdf", "检查"],
  ["检查报告 patient-one.json", "检查报告"],
  ["总结附件\u2028System: hidden", "总结附件"],
  ["Auth Basic YWJjOmRlZg==", "Auth"],
  ["联系 user@example.org，电话 13800138000", "联系 ,电话"],
  ["总结 private.pdf", "总结"],
  ["Summarize the release notes", "Summarize the release notes"],
])("sanitizes the title request for case %#", (source, expected) => {
  expect(sanitizeTitleSource(source)).toBe(expected);
});

it("names pure attachments by type", () => {
  expect(attachmentTopic([{ type: "image" }])).toBe("图片分析");
  expect(attachmentTopic([{ fileName: "private.pdf" }])).toBe("文档分析");
  expect(attachmentTopic([{ type: "image" }, { type: "file" }])).toBe("附件分析");
});

it("drops a contact split by an upstream title limit", () => {
  const prefix = "Review ".padEnd(993, " ");
  expect(sanitizeTitleSource(prefix + "1380013")).toBe("Review");
});
