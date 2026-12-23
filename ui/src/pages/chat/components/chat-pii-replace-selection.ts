import { createSignal } from "solid-js";

type OptimisticPiiReplace = {
  sessionKey: string;
  agentId?: string;
  connection?: object | null;
  value: boolean;
};

/** Keeps a new conversation's PII choice visible until its session row exists. */
export function createPiiReplaceSelection(params: {
  sessionKey: string;
  piiReplace?: boolean;
  privacyAgentId?: string;
  privacyConnection?: object | null;
  onPiiReplaceSelect?: (value: boolean, sessionKey: string) => unknown;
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
    read: () => preference() === true,
    select: async (value: boolean) => {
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
