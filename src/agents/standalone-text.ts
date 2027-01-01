// Negative tool instructions alone say nothing about whether earlier images matter.
export function independentTextTurn(prompt: string) {
  if (prompt.length > 512) {
    return false;
  }
  const question = prompt
    .replace(/^(?:纯文字(?:测试|问题)?|只用文字)[，,。！!]\s*/u, "")
    .replace(
      /^(?:不需要|无需|不要)参考(?:历史|之前的)?(?:图片|附件)(?:或调用工具)?[。.!！,，]\s*/u,
      "",
    );
  return (
    /^(?:hi|hello|hey|你好|您好|嗨|在吗)[!！?？。.,，\s]*$/iu.test(question) ||
    /^(?:请)?(?:只回答|计算|what is )?\s*\d+\s*(?:加|减|乘|除以|[+*/×÷-])\s*\d+\s*(?:的结果)?[。.!！?？]?$/iu.test(
      question,
    )
  );
}
