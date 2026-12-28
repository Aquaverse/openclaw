import { createChangeListeners } from "../../../src/shared/listeners.js";

let reportHttpFailure: ((url: string, loginRequired?: boolean) => void) | undefined;
const restoredListeners = createChangeListeners({ snapshot: true });

export function bindBrowserHttpFailures(
  listener: (url: string, loginRequired?: boolean) => void,
): () => void {
  reportHttpFailure = listener;
  return () => {
    if (reportHttpFailure === listener) {
      reportHttpFailure = undefined;
    }
  };
}

export function subscribeBrowserAuthRestored(listener: () => void): () => void {
  const stop = restoredListeners.subscribe(listener);
  return () => {
    stop();
  };
}

export function notifyBrowserAuthRestored(): void {
  // A retry can replace its resource subscription during notification.
  restoredListeners.publish();
}

/** Preserve each caller's response, cancellation, and retry policy. */
export async function fetchControlUiResource(url: string, init?: RequestInit): Promise<Response> {
  const owner = reportHttpFailure;
  const reportFailure = (loginRequired = false) => {
    if (!init?.signal?.aborted) {
      if (owner === reportHttpFailure) {
        owner?.(url, loginRequired);
      }
    }
  };
  try {
    const response = await fetch(url, init);
    if (response.status === 401 || response.status === 403) {
      const required = response.headers?.get("X-AskPepio-Login") === "required";
      if (required || response.status === 401) {
        reportFailure(required);
      }
    }
    return response;
  } catch (error) {
    reportFailure();
    throw error;
  }
}
