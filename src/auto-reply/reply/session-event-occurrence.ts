import { execRequestAbortSignal } from "../../infra/exec-request-context.js";
import {
  claimSessionEventOccurrenceInput,
  type prepareSessionEventInput,
  resolveSessionEventExecRequestOwners,
} from "./session-event-context.js";
import type { SessionEventOptions } from "./session-event-contract.js";

export function acquireSessionEventOccurrence(
  text: string,
  options: SessionEventOptions,
  { agentId, sessionKey, operatorAuthority }: ReturnType<typeof prepareSessionEventInput>,
  route: SessionEventOptions["deliveryContext"],
) {
  const controller = new AbortController();
  const execRequestOwners = resolveSessionEventExecRequestOwners(options);
  const requestSignal = execRequestAbortSignal(execRequestOwners, options.abortSignal);
  const signal = AbortSignal.any(
    [requestSignal, controller.signal, operatorAuthority?.signal].filter(
      (value): value is AbortSignal => Boolean(value),
    ),
  );
  signal.throwIfAborted();
  const claim = claimSessionEventOccurrenceInput({
    text,
    options,
    sessionKey,
    agentId,
    route,
    execRequestOwners,
    cancel: () => controller.abort(),
  });
  let releaseOperatorAuthority: (() => void) | undefined;
  try {
    // Transfer custody before the completed process releases its original source.
    releaseOperatorAuthority = operatorAuthority?.retain?.();
  } catch (error) {
    claim.ownership.cancel();
    throw error;
  }
  return { ...claim, controller, signal, execRequestOwners, releaseOperatorAuthority };
}
