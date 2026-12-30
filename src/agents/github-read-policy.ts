import type { OperationalRunInstanceRef } from "./operational-run-instance.js";

// A run can narrow the available routes. No prompt or credential survives the run.
const nativeReads = new WeakSet<OperationalRunInstanceRef>();

export function bindGitHubReadPolicy(
  run: OperationalRunInstanceRef,
  goal: string,
  eligible: boolean,
) {
  nativeReads.delete(run);
  if (!eligible || !goal?.trim()) {
    return;
  }
  const restricted =
    /(?:只允许|只准|只能|仅限|仅用|只用|仅使用|只使用|仅通过|只通过|仅调用|只调用|限定使用|仅可|必须使用)|(?:禁止|不要|不得|不允许|不使用|不用|不准|不可|别用|不走).{0,60}(?:回退|其他|其它|命令|本地|工具|gh\b|ssh\b|cli\b)|\b(?:only (?:use|using|via|through|with|the|github(?:_read|_search)?|gh|personal|oauth|ssh)|(?:github(?:_read|_search)?|gh|tools?|personal|oauth|connector|connection|ssh) only|exclusively|no fallback|(?:never|without|no|avoid|not|don't|mustn't)\b.{0,50}\b(?:gh|cli|ssh|shell|fallback|other tools?|alternatives?))\b/iu;
  if (!restricted.test(goal)) {
    nativeReads.add(run);
  }
}

export function allowsGitHubNativeRead(run?: OperationalRunInstanceRef) {
  return run !== undefined && nativeReads.has(run);
}
