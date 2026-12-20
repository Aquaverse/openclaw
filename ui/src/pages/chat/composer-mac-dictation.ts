type MacDictationListener = (active: boolean) => void;

let active = false;
const listeners = new Set<MacDictationListener>();

let pendingStart: number | undefined;

function setActive(value: boolean): void {
  window.clearTimeout(pendingStart);
  pendingStart = undefined;
  active = value;
  for (const listener of listeners) {
    listener(active);
  }
  releaseIdleBridge();
}

// Cover the gap between posting to WebKit and native acknowledgement. A discarded
// bridge message must not leave the microphone selected indefinitely.
export function markMacDictationStarting(): void {
  setActive(true);
  pendingStart = window.setTimeout(() => setActive(false), 2000);
}

function onNativeState(event: Event): void {
  if (event instanceof CustomEvent && typeof event.detail?.active === "boolean") {
    setActive(event.detail.active);
  }
}

function releaseIdleBridge(): void {
  // Keep listening for the system stop button while switching conversations.
  if (!active && listeners.size === 0) {
    window.removeEventListener("askpepio-dictation", onNativeState);
  }
}

/** Native macOS dictation belongs to the WebView, so its state survives route changes. */
export function readMacDictationActive(): boolean {
  return active;
}

export function subscribeMacDictation(listener: MacDictationListener): () => void {
  window.addEventListener("askpepio-dictation", onNativeState);
  listeners.add(listener);
  listener(active);
  return () => {
    listeners.delete(listener);
    releaseIdleBridge();
  };
}
