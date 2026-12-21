import {
  getGeneratedMediaTaskIdsForSessionKey,
  hasNewGeneratedMediaTaskForSessionKey,
} from "../../agents/media-generation-activity.js";
import type { CronRunExecutionParams } from "./run-execution.types.js";

// A tool can send mail even if its result is lost. The fallback runner must not replay that prompt.
export function createCronAttemptGuard(
  sessionKey: string,
  note: CronRunExecutionParams["lifecycle"]["note"],
) {
  let media: ReadonlySet<string> = new Set();
  let toolStarted = false;
  return {
    begin() {
      media = getGeneratedMediaTaskIdsForSessionKey(sessionKey);
    },
    note(event: Parameters<typeof note>[0]) {
      if (event.stream === "tool" && event.data.phase === "start") {
        toolStarted = true;
      }
      note(event);
    },
    hasCommittedSideEffect: () =>
      toolStarted || hasNewGeneratedMediaTaskForSessionKey(sessionKey, media),
  };
}
