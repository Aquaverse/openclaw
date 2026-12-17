import type { loadRuntimePluginCandidate } from "./loader-runtime-candidate.js";
import { getPluginCache } from "./plugin-cache.js";
import { PluginInventoryRetiredError } from "./plugin-instance-error.js";

type CandidateSteps = ReturnType<typeof loadRuntimePluginCandidate>;
type RunCandidate = <T>(run: () => T) => T;
export type PendingPluginPreparation = {
  id: string;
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
): Generator<(() => Promise<void>) | undefined, void> {
  if (!preparing.length) {
    return;
  }
  const batch = preparing.splice(0);
  // Start the bounded batch together, but only wait for the next registration
  // in manifest order. The synchronous CLI skips yielded acquisition callbacks.
  let pending: Promise<void | { reason: unknown }>[] | undefined;
  let completed = 0;
  try {
    for (const { steps } of batch) {
      let outcome: void | { reason: unknown } = undefined;
      yield async () => {
        pending ??= batch.map(({ prepare }) =>
          Promise.resolve()
            .then(() => runCandidate(prepare))
            .catch((reason: unknown) => ({ reason })),
        );
        outcome = await pending[completed];
      };
      if (getPluginCache().retirement) {
        throw new PluginInventoryRetiredError();
      }
      completed++;
      const step = runCandidate(() => (outcome ? steps.throw(outcome.reason) : steps.next()));
      yield* finishPluginCandidate(steps, step, runCandidate);
      yield;
      if (getPluginCache().retirement) {
        throw new PluginInventoryRetiredError();
      }
    }
  } catch (error) {
    // Prepared instances are not in registry.plugins until their continuation runs.
    // On an aborted load, let each suspended candidate roll back its own capture.
    const remaining = pending?.slice(completed);
    if (remaining?.length) {
      yield async () => {
        await Promise.all(remaining);
      };
    }
    const failures: unknown[] = [error];
    for (const { steps } of batch.slice(completed)) {
      try {
        runCandidate(() => steps.throw(new PluginInventoryRetiredError()));
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
    }
    if (failures.length > 1) {
      throw new AggregateError(failures, "Plugin preparation and rollback failed", {
        cause: error,
      });
    }
    throw error;
  }
}
