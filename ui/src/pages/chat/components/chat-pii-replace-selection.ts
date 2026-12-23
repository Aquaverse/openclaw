import { createSignal } from "solid-js";
import type { PiiReplaceSelection } from "../../../../../src/shared/askpepio-privacy.ts";

type OptimisticPiiReplace = {
  sessionKey: string;
  agentId?: string;
  connection?: object | null;
  value: PiiReplaceSelection;
};

/** Keeps a new conversation's PII choice visible until its session row exists. */
export function createPiiReplaceSelection(params: {
  sessionKey: string;
  piiReplace?: PiiReplaceSelection;
  privacyAgentId?: string;
  privacyConnection?: object | null;
  onPiiReplaceSelect?: (value: PiiReplaceSelection, sessionKey: string) => unknown;
}) {
  const [optimistic, setOptimistic] = createSignal<OptimisticPiiReplace>();
  const preference = () => {
    const selection = optimistic();
    return selection?.sessionKey === params.sessionKey &&
      selection.agentId === params.privacyAgentId &&
      selection.connection === params.privacyConnection
      ? selection.value
      : params.piiReplace;
  };
  return {
    preference,
    read: () => Boolean(preference()),
    select: async (value: PiiReplaceSelection) => {
      const selection = {
        sessionKey: params.sessionKey,
        agentId: params.privacyAgentId,
        connection: params.privacyConnection,
        value,
      };
      setOptimistic(selection);
      let accepted = false;
      try {
        accepted =
          (await params.onPiiReplaceSelect?.(selection.value, selection.sessionKey)) !== false;
      } finally {
        if (!accepted || params.piiReplace === value) {
          setOptimistic((current) => (current === selection ? undefined : current));
        }
      }
    },
  };
}
