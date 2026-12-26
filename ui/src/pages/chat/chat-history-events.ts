/** The primary chat pane has committed its first ready transcript render. */
export const CHAT_ROUTE_READY_EVENT = "openclaw-chat-route-ready";

/** Dispatched by a pane whenever its authoritative transcript starts or stops loading. */
export const CHAT_TRANSCRIPT_LOADING_CHANGED_EVENT = "openclaw-chat-transcript-loading-changed";

/** Pane membership or conversation presentation changed, including a detached loading pane. */
export const CHAT_PANE_LIFECYCLE_CHANGED_EVENT = "openclaw-chat-pane-lifecycle-changed";

/** A pane entered or left transient history/subscription recovery. */
export const CHAT_HISTORY_RECOVERY_CHANGED_EVENT = "openclaw-chat-history-recovery-changed";

/** Run activity stays observable while hidden panes defer their Lit render. */
export const CHAT_RUN_ACTIVITY_CHANGED_EVENT = "openclaw-chat-run-activity-changed";

/** The selected chat mounted or unmounted its exact inline approval card. */
export const CHAT_INLINE_APPROVAL_PRESENTATION_CHANGED_EVENT =
  "openclaw-chat-inline-approval-presentation-changed";

export type ChatInlineApprovalPresentationDetail = {
  sessionKey: string;
  approvalId: string;
  presented: boolean;
};

// A native bridge can attach after the card mounted. Retain receipts only for the
// lifetime of their Solid refs, scoped to the pane that actually presents them.
const presentations = new Map<HTMLElement, ChatInlineApprovalPresentationDetail>();

export function registerInlineApproval(
  element: HTMLElement,
  sessionKey: string,
  approvalId: string,
) {
  const receipt = { sessionKey, approvalId, presented: true };
  const publish = (detail: ChatInlineApprovalPresentationDetail) =>
    element.ownerDocument.dispatchEvent(
      new CustomEvent(CHAT_INLINE_APPROVAL_PRESENTATION_CHANGED_EVENT, { detail }),
    );
  presentations.set(element, receipt);
  // Solid refs can run before insertion into the pane.
  queueMicrotask(() => {
    if (presentations.get(element) === receipt && element.isConnected) {
      publish(receipt);
    }
  });
  return () => {
    if (presentations.get(element) === receipt) {
      presentations.delete(element);
      publish({ ...receipt, presented: false });
    }
  };
}

export function presentedInlineApproval(pane: HTMLElement) {
  for (const [element, receipt] of presentations) {
    if (pane.contains(element)) {
      return receipt;
    }
  }
  return undefined;
}
