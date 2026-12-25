// Match the whole answer. An acknowledgement followed by actual findings is a result.
export function isScheduledAcknowledgement(text: string | undefined, request: string): boolean {
  const answer = text?.trim();
  if (!answer || answer.length > 240) {
    return false;
  }
  const bare = answer.replace(/[.!。！]+$/u, "").trim();
  if (
    !/^(?:收到(?:了)?|好的|明白(?:了)?|已了解|acknowledged|understood|got it|ok(?:ay)?)$/iu.test(
      bare,
    ) &&
    !/^(?:收到|好的|明白了)[，。！,! ]+\s*(?:后续|之后|今后)?我会(?:按|按照|遵循)更新后的\s*(?:AskPepio|OpenClaw)?\s*(?:规范|要求|规则|指令)(?:执行)?$/iu.test(
      bare,
    ) &&
    !/^(?:acknowledged|understood|got it)[.,! ]+\s*i(?: will|['’]ll) follow the updated (?:AskPepio |OpenClaw )?(?:instructions|rules|guidelines)(?: going forward)?$/iu.test(
      bare,
    )
  ) {
    return false;
  }
  return !request.toLowerCase().includes(bare.toLowerCase());
}
