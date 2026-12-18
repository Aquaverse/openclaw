import type { loadRuntimePluginCandidate } from "./loader-runtime-candidate.js";
import { getPluginCache } from "./plugin-cache.js";
import { PluginInventoryRetiredError } from "./plugin-instance-error.js";

type CandidateSteps = ReturnType<typeof loadRuntimePluginCandidate>;
type RunCandidate = <T>(run: () => T) => T;
export type PendingPluginPreparation = {
  id: string;
  pending?: Promise<void | { reason: unknown }>;
  steps: CandidateSteps;
  prepare: () => Promise<void>;
};

export function* finishPluginCandidate(
  steps: CandidateSteps,
  initialStep: IteratorResult<(() => Promise<void>) | undefined, void>,
  runCandidate: RunCandidate,
): Generator<(() => Promise<void>) | undefined, void> {
  let step = initialStep;
  while (!step.done) {
    const prepare = step.value;
    try {
      yield prepare && (() => runCandidate(prepare));
      step = runCandidate(() => steps.next());
    } catch (error) {
      step = runCandidate(() => steps.throw(error));
    }
  }
}
export function* finishPluginPreparations(
  preparing: PendingPluginPreparation[],
  runCandidate: RunCandidate,
  count = preparing.length,
): Generator<(() => Promise<void>) | undefined, void> {
  // At capacity, free just the oldest slot. The next source can then overlap a
  // slow sibling, without evaluating or registering plugins out of order.
  try {
    for (let remaining = count; remaining > 0; remaining--) {
      const first = preparing[0];
      if (!first) {
        break;
      }
      let outcome: void | { reason: unknown } = undefined;
      yield async () => {
        for (const item of preparing) {
          item.pending ??= Promise.resolve()
            .then(() => runCandidate(item.prepare))
            .catch((reason: unknown) => ({ reason }));
        }
        outcome = await first.pending;
      };
      if (getPluginCache().retirement) {
        throw new PluginInventoryRetiredError();
      }
      preparing.shift();
      const { steps } = first;
      const step = runCandidate(() => (outcome ? steps.throw(outcome.reason) : steps.next()));
      yield* finishPluginCandidate(steps, step, runCandidate);
      yield;
      if (getPluginCache().retirement) {
        throw new PluginInventoryRetiredError();
      }
    }
  } catch (error) {
    yield* abortPluginPreparations(preparing, runCandidate, error);
  }
}

export function* queuePluginPreparation(
  preparing: PendingPluginPreparation[],
  runCandidate: RunCandidate,
  id: string,
  steps: CandidateSteps,
  capacity: number,
): Generator<(() => Promise<void>) | undefined, ReturnType<CandidateSteps["next"]> | undefined> {
  let step;
  try {
    step = runCandidate(() => steps.next());
  } catch (error) {
    return yield* abortPluginPreparations(preparing, runCandidate, error);
  }
  if (step.done || !step.value) {
    return step;
  }
  preparing.push({ id, steps, prepare: step.value });
  if (preparing.length === capacity) {
    yield* finishPluginPreparations(preparing, runCandidate, 1);
  }
  return undefined;
}

function* abortPluginPreparations(
  preparing: PendingPluginPreparation[],
  runCandidate: RunCandidate,
  error: unknown,
): Generator<() => Promise<void>, never> {
  // Unpublished instances must release their captures even if the next preflight fails.
  const remaining = preparing.splice(0);
  if (remaining.some((item) => item.pending)) {
    yield async () => {
      await Promise.all(remaining.map((item) => item.pending));
    };
  }
  const failures: unknown[] = [error];
  for (const { steps } of remaining) {
    try {
      runCandidate(() => steps.throw(new PluginInventoryRetiredError()));
    } catch (cleanupError) {
      failures.push(cleanupError);
    }
  }
  if (failures.length > 1) {
    throw new AggregateError(failures, "Plugin preparation and rollback failed", { cause: error });
  }
  throw error;
}
