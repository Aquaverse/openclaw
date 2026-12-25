// Match the whole answer. An acknowledgement followed by actual findings is a result.
export function isScheduledAcknowledgement(text: string | undefined, request: string): boolean {
  const answer = text?.trim();
  if (!answer || answer.length > 240) {
    return false;
  }
  const bare = answer
    .replace(/[*_\x60]/gu, "")
    .replace(/[.!。！]+$/u, "")
    .trim();
  if (
    !/^(?:收到(?:了)?|好的|明白(?:了)?|已了解)(?:[，。！,!\s]+(?:后续|之后|今后|以后)?我(?:会|将)(?:按照?|遵循|遵守)\s*(?:最新|更新后|新|调整后)的?\s*(?:AskPepio|OpenClaw)?\s*(?:规范|要求|规则|指令)(?:继续)?(?:执行|操作)?)?$/iu.test(
      bare,
    ) &&
    !/^(?:acknowledged|understood|got it|ok(?:ay)?)(?:[.,!\s]+i(?: will|['’]ll) follow the (?:updated|latest|new) (?:AskPepio |OpenClaw )?(?:instructions|rules|guidelines)(?: going forward)?)?$/iu.test(
      bare,
    )
  ) {
    return false;
  }
  return !request
    .split(
      /(?:回复|输出|返回|reply(?: with)?|respond(?: with)?|return|output)\s*(?:exactly|only)?[\s:：“"'「\x60]*/iu,
    )
    .slice(1)
    .some((part) => part.toLowerCase().startsWith(bare.toLowerCase()));
}
