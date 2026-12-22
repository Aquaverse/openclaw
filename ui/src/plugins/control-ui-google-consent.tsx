import { Show } from "solid-js";
import { InlineAlert } from "../components/solid/inline-alert.tsx";
export type GoogleConsentCopy = {
  googleFirstHint: string;
  googleMoreHint: string;
  googleSharedGrant: string;
  googleWaiting: string;
  googleCancel: string;
  googleSkipped: string;
  googleExpired: string;
};
export type GoogleConsentState = "waiting" | "missing" | "expired" | null;
export function GoogleConsent(props: {
  copy: GoogleConsentCopy;
  state: GoogleConsentState;
  additional: boolean;
  cancel: () => void;
  grant?: () => void;
  label?: string;
  busy: boolean;
}) {
  const waiting = () => props.state === "waiting";
  return (
    <>
      <Show when={props.state === "missing" || props.state === "expired"}>
        <InlineAlert tone="danger">
          {props.state === "expired" ? props.copy.googleExpired : props.copy.googleSkipped}
        </InlineAlert>
      </Show>
      <InlineAlert
        tone="warning"
        action={
          <Show
            when={waiting()}
            fallback={
              <Show when={props.grant}>
                <button
                  type="button"
                  class="btn primary btn--sm"
                  disabled={props.busy}
                  onClick={() => props.grant?.()}
                >
                  {props.label}
                </button>
              </Show>
            }
          >
            <button type="button" class="btn btn--sm" onClick={() => props.cancel()}>
              {props.copy.googleCancel}
            </button>
          </Show>
        }
      >
        <Show when={waiting()}>
          <strong>{props.copy.googleWaiting} </strong>
        </Show>
        <Show when={props.grant}>
          <strong>{props.copy.googleSharedGrant} </strong>
        </Show>
        {props.additional ? props.copy.googleMoreHint : props.copy.googleFirstHint}
      </InlineAlert>
    </>
  );
}
