import { lazy, Show } from "solid-js";
import type { ExecApprovalCardProps } from "../../../components/exec-approval-card-solid.tsx";
import { elementRef } from "../../../lib/reactive/element-ref.ts";
import { registerInlineApproval } from "../chat-history-events.ts";
import { ChatLazyBoundary } from "./chat-lazy-boundary.tsx";

const ExecApprovalCard = lazy(() => import("../../../components/exec-approval-card-solid.tsx"), {
  export: "ExecApprovalCard",
});

export function ChatInlineApproval(
  props: Omit<ExecApprovalCardProps, "variant"> & {
    sessionKey: string;
    presented: boolean;
  },
) {
  const publishPresentation = (element: HTMLElement) =>
    registerInlineApproval(element, props.sessionKey, props.approval.id);
  return (
    <div
      class="chat-inline-approval"
      data-inline-approval-id={props.presented ? props.approval.id : undefined}
    >
      <Show when={props.presented}>
        <span ref={elementRef(publishPresentation)} hidden aria-hidden="true" />
      </Show>
      <ChatLazyBoundary>
        <ExecApprovalCard
          props={{
            approval: props.approval,
            sourceSession: props.sourceSession,
            currentSessionKey: props.currentSessionKey,
            nodeDisplayName: props.nodeDisplayName,
            busy: props.busy,
            connected: props.connected,
            canGrant: props.canGrant,
            error: props.error,
            variant: "inline",
            pendingCount: props.pendingCount,
            onOpenPending: props.onOpenPending,
            onDecision: props.onDecision,
          }}
        />
      </ChatLazyBoundary>
    </div>
  );
}
