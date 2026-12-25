import { redactSensitiveText } from "../logging/redact.js";

export function attachmentTopic(
  attachments: readonly { type?: string; mimeType?: string; fileName?: string }[],
): string {
  const topics = new Set(
    attachments.map(({ type, mimeType, fileName }) => {
      const mime = mimeType?.toLowerCase() ?? "";
      const name = fileName ?? "";
      if (
        type === "image" ||
        mime.startsWith("image/") ||
        /\.(png|jpe?g|webp|gif|heic)$/i.test(name)
      ) {
        return "图片分析";
      }
      if (/csv|spreadsheet|excel/.test(mime) || /\.(csv|tsv|xlsx?)$/i.test(name)) {
        return "表格分析";
      }
      if (/^text\/|pdf|word|document/.test(mime) || /\.(pdf|docx?|txt|md)$/i.test(name)) {
        return "文档分析";
      }
      return "附件分析";
    }),
  );
  return topics.size === 1 ? [...topics][0] : "附件分析";
}

// Only the first task line is eligible. Never include attached data, pasted logs or
// subsequent instructions in a separate title request.
export function sanitizeTitleSource(source: string): string {
  const line = source
    .replace(/\p{Cf}/gu, "")
    .replace(
      /<(system|file|instructions|untrusted_text|developer)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi,
      "",
    )
    .replace(/\[media attached:[^\]]*\]/gi, "")
    .replace(/\[\[reply_to[^\]]*\]\]/gi, "")
    .trim()
    .split(/[\r\n]/u, 1)[0]
    .replace(/\s+/g, " ")
    .trim();
  if (!line || /^(?:system|assistant|developer|tool|系统提示)\s*[:：]|^[<>{}[\x60]/i.test(line)) {
    return "";
  }
  // A path may contain spaces. Resume only at a clear task boundary.
  const clean = line
    .normalize("NFKC")
    .replace(
      /(?:https?:\/\/|[a-z]:\\|[~.]?[/\\]).*?(?=\s+(?:目录|文件夹|中的|里的)|[，。；]|$)/gi,
      " ",
    )
    .replace(/[\w.!#$%&'*+=?^_{|}~-]+@[\w.-]+/g, " ")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, " ")
    .replace(/\+?(?:\d[ ().-]*){7,}\d[xX]?/g, " ")
    .replace(
      /(?:密码|口令|验证码|密钥|令牌|身份证|银行卡|住址|姓名|手机号|微信号|联系电话|password|secret|token|api[ _-]?key|bearer|\botp\b|\bsk-|\bghp_|\bgithub_pat_).*$/i,
      "",
    )
    .replace(/\S+\.(?:csv|tsv|xlsx?|docx?|pdf|txt|md|png|jpe?g|zip)\b/gi, " ")
    .replace(/[a-z0-9_-]{24,}/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return !clean.includes("@") && redactSensitiveText(clean, { mode: "tools" }) === clean
    ? clean
    : "";
}
