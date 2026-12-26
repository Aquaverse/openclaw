import { setImmediate as nextTurn } from "node:timers/promises";

export async function finishGenerationSlices<T>(
  advance: () => IteratorResult<void, T>,
  assertAvailable: () => void,
  yieldTurn: () => Promise<void> = nextTurn,
): Promise<T> {
  // File batches close their guarded roots independently. Keep cheap batches
  // together but service pending Gateway traffic after at most eight or 2 ms.
  let started = performance.now();
  let batches = 0;
  let step = advance();
  while (!step.done) {
    batches++;
    if (batches >= 8 || performance.now() - started >= 2) {
      await yieldTurn();
      started = performance.now();
      batches = 0;
    }
    assertAvailable();
    step = advance();
  }
  return step.value;
}
