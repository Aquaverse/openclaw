type MacDictationListener = (active: boolean) => void;

let active = false;
let installed = false;
const listeners = new Set<MacDictationListener>();

function installNativeStateBridge(): void {
  if (installed || typeof window === "undefined") {
    return;
  }
  installed = true;
  window.addEventListener("askpepio-dictation", (event: Event) => {
    if (!(event instanceof CustomEvent) || typeof event.detail?.active !== "boolean") {
      return;
    }
    active = event.detail.active;
    for (const listener of listeners) {
      listener(active);
    }
  });
}

/** Native macOS dictation belongs to the WebView, so its state survives route changes. */
export function readMacDictationActive(): boolean {
  installNativeStateBridge();
  return active;
}

export function subscribeMacDictation(listener: MacDictationListener): () => void {
  installNativeStateBridge();
  listeners.add(listener);
  listener(active);
  return () => listeners.delete(listener);
}
