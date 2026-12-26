import { listen } from "../../lib/reactive/listener.ts";

type DictationState = "idle" | "starting" | "active";
type MacDictationListener = (state: DictationState) => void;

let state: DictationState = "idle";
const listeners = new Set<MacDictationListener>();

let stopListening: (() => void) | undefined;
let pendingStart: number | undefined;

function setState(value: DictationState): void {
  window.clearTimeout(pendingStart);
  pendingStart = undefined;
  state = value;
  for (const listener of listeners) {
    listener(state);
  }
  releaseIdleBridge();
}

// Cover the gap between posting to WebKit and native acknowledgement. A discarded
// bridge message must not leave the microphone selected indefinitely.
export function markMacDictationStarting(): void {
  setState("starting");
  pendingStart = window.setTimeout(() => setState("idle"), 2000);
}

function onNativeState(event: Event): void {
  if (event instanceof CustomEvent && typeof event.detail?.active === "boolean") {
    if (event.detail.active && event.detail.starting) {
      setState("starting");
      // Some AppKit sessions emit only DidEnd. Keep Stop available even then.
      pendingStart = window.setTimeout(() => setState("active"), 5000);
    } else {
      setState(event.detail.active ? "active" : "idle");
    }
  }
}

function releaseIdleBridge(): void {
  // Keep listening for the system stop button while switching conversations.
  if (state === "idle" && listeners.size === 0) {
    stopListening?.();
    stopListening = undefined;
  }
}

/** Native macOS dictation belongs to the WebView, so its state survives route changes. */
export function readMacDictationState(): DictationState {
  return state;
}

export function subscribeMacDictation(listener: MacDictationListener): () => void {
  stopListening ??= listen(window, "askpepio-dictation", onNativeState);
  listeners.add(listener);
  listener(state);
  return () => {
    listeners.delete(listener);
    releaseIdleBridge();
  };
}
