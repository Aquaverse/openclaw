import { createMemo } from "solid-js";
import { t } from "../lib/reactive/i18n.ts";
import { Icon } from "./solid/icon.tsx";
import "./tooltip.ts";

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const maskedValue = (value: string) =>
  "*".repeat(Array.from(graphemeSegmenter.segment(value)).length);

export function SensitiveInput(props: {
  id: string;
  value: string;
  revealed: boolean;
  nativeMask?: boolean;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  label?: string;
  onInput: (value: string) => void;
  onToggle: () => void;
}) {
  let field!: HTMLInputElement;
  let maskText: HTMLSpanElement | undefined;
  const value = createMemo(() => props.value);
  const visibilityLabel = () =>
    t(props.revealed ? "configForm.hideValue" : "configForm.revealValue");
  const syncMask = (input: HTMLInputElement) => {
    if (maskText && !props.nativeMask) {
      maskText.textContent = props.revealed ? "" : maskedValue(input.value);
      maskText.style.transform = `translateX(${-input.scrollLeft}px)`;
    }
  };
  return (
    <span
      class="oc-sensitive-input"
      data-sensitive-input
      data-sensitive-mask-ready={String(!props.nativeMask)}
      data-revealed={String(props.revealed)}
    >
      <span
        class="oc-sensitive-mask"
        aria-hidden="true"
        data-sensitive-mask
        hidden={props.nativeMask || props.revealed}
      >
        <span
          ref={(element) => {
            maskText = element;
          }}
          data-sensitive-mask-text
        >
          {props.nativeMask || props.revealed ? "" : maskedValue(value())}
        </span>
      </span>
      <input
        ref={(element) => {
          field = element;
        }}
        id={props.id}
        class="input"
        name="wizard-text"
        type={props.revealed ? "text" : "password"}
        autocomplete="off"
        autocapitalize="none"
        autocorrect="off"
        spellcheck="false"
        placeholder={props.placeholder ?? ""}
        value={value()}
        disabled={props.disabled}
        aria-invalid={props.invalid ? "true" : undefined}
        aria-describedby={props.describedBy}
        aria-label={props.label}
        data-sensitive-value
        onInput={(event) => {
          syncMask(event.currentTarget);
          props.onInput(event.currentTarget.value);
        }}
        onChange={(event) => syncMask(event.currentTarget)}
        onFocus={(event) => syncMask(event.currentTarget)}
        onScroll={(event) => syncMask(event.currentTarget)}
      />
      <button
        type="button"
        class="oc-sensitive-toggle"
        aria-label={visibilityLabel()}
        aria-controls={props.id}
        aria-pressed={props.revealed ? "true" : "false"}
        data-sensitive-icon={props.revealed ? "eye-off" : "eye"}
        disabled={props.disabled}
        onMouseDown={(event) => {
          if (props.nativeMask && field.matches(":focus")) {
            event.preventDefault();
          }
        }}
        onClick={() => {
          const { selectionStart, selectionEnd, selectionDirection } = field;
          props.onToggle();
          if (props.nativeMask && selectionStart !== null && selectionEnd !== null) {
            field.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? "none");
          }
        }}
      >
        <Icon name={props.revealed ? "eyeOff" : "eye"} />
      </button>
    </span>
  );
}
