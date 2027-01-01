import { isLoopbackHostname } from "../lib/gateway-locality.ts";
import { canReloadControlUiDocument, hasPendingDocumentInput } from "./document-reload-guard.ts";
import type { ApplicationGatewaySnapshot } from "./gateway.ts";

type NativeHost = Window & {
  webkit?: { messageHandlers?: { openclawCommands?: { postMessage: (body: unknown) => void } } };
};
type Snapshot = Pick<
  ApplicationGatewaySnapshot,
  | "phase"
  | "lastCloseCode"
  | "lastErrorCode"
  | "restartPending"
  | "suspensionPhase"
  | "deferredIntentCount"
>;

// A failed upgrade with live HTTP is heuristically marked busy. It can
// also be a lost desktop session after sleep. Explicit refusals stay final.
export function isAmbiguousUpgrade(state: Snapshot) {
  return (
    state.phase === "reconnecting" &&
    state.lastErrorCode === "GATEWAY_BUSY" &&
    state.lastCloseCode === 1006
  );
}

// Only the visible local desktop dashboard may escalate a transport retry.
// The caller supplies a fresh, same-origin /healthz result for the same client.
export function nativeGatewayRecovery(host: NativeHost, doc: Document) {
  const bridge = host.webkit?.messageHandlers?.openclawCommands;
  if (!bridge || !isLoopbackHostname(host.location.hostname)) {
    return;
  }
  let since: number | undefined;
  let pausedAt: number | undefined;
  let lastAttempt = 0;
  let attempts = 0;
  let revision: number | undefined;
  let reloaded = false;
  let closeCode = 0;
  const trace = (stage: string, startedAt = since) => {
    try {
      const payload = {
        type: "gateway-recovery",
        stage,
        attempts,
        closeCode,
        elapsedMs: Math.max(0, Date.now() - (startedAt ?? Date.now())),
      };
      // WKScriptMessageHandler accepts only the payload, unlike Window.postMessage.
      // oxlint-disable-next-line unicorn/require-post-message-target-origin
      bridge.postMessage(payload);
    } catch {
      // The WebView can lose its bridge during teardown.
    }
  };
  return {
    sync(state: Snapshot, currentRevision: number | undefined) {
      // A connected socket can still be waiting for admission. Time this separately
      // from transport loss so the wait never counts toward a document reload.
      if (revision !== currentRevision) {
        pausedAt = undefined;
      }
      if (
        state.phase === "connected" &&
        state.suspensionPhase &&
        state.suspensionPhase !== "accepting"
      ) {
        if (pausedAt === undefined) {
          pausedAt = Date.now();
          trace("paused", pausedAt);
        }
        since = undefined;
        attempts = 0;
        closeCode = 0;
        revision = currentRevision;
        return;
      }
      if (pausedAt !== undefined && state.phase === "connected" && !state.restartPending) {
        trace("connected", pausedAt);
      }
      pausedAt = undefined;
      if (
        state.phase !== "reconnecting" ||
        (state.lastErrorCode && !isAmbiguousUpgrade(state)) ||
        state.restartPending ||
        (state.suspensionPhase && state.suspensionPhase !== "accepting") ||
        doc.visibilityState !== "visible" ||
        revision !== currentRevision
      ) {
        if (since !== undefined && revision === currentRevision) {
          trace(state.phase === "connected" ? "connected" : "paused");
        }
        since = undefined;
        attempts = 0;
        revision = currentRevision;
        return;
      }
      if (since === undefined) {
        closeCode = state.lastCloseCode ?? 0;
        since = Date.now();
        lastAttempt = since;
        trace("transport-lost");
      }
    },
    recover(state: Snapshot, bootstrapPending: boolean) {
      if (since === undefined || reloaded || Date.now() - lastAttempt < 10000) {
        return "wait";
      }
      lastAttempt = Date.now();
      if (
        attempts >= 2 &&
        !isAmbiguousUpgrade(state) &&
        !bootstrapPending &&
        !state.deferredIntentCount &&
        canReloadControlUiDocument() &&
        !hasPendingDocumentInput(doc)
      ) {
        try {
          const key = "askpepio.gateway.lastRecoveryReload";
          const last = host.sessionStorage.getItem(key);
          if (!last || Date.now() - Number(last) > 300000) {
            host.sessionStorage.setItem(key, String(Date.now()));
            reloaded = true;
            trace("reload");
            host.location.reload();
            return "reload";
          }
        } catch {
          // No durable loop guard: keep the current page and recover its socket.
          reloaded = false;
        }
      }
      attempts++;
      trace("retry");
      return "retry";
    },
  };
}

// Measure link availability, not RPC completion. Recovery placeholders are disabled buttons.
export function observeDesktopRail(host: NativeHost, rail: HTMLElement) {
  const bridge = host.webkit?.messageHandlers?.openclawCommands;
  if (!bridge || !isLoopbackHostname(host.location.hostname)) {
    return;
  }
  let clock: number | undefined;
  let tools: number | undefined;
  let visible: number | undefined;
  const buttons = rail.getElementsByTagName("button");
  // This live collection excludes disabled recovery buttons. Sample only links
  // inside the mounted rail and stop as soon as both destinations are usable.
  const links = rail.getElementsByTagName("a");
  const observer = new MutationObserver(sample);
  const stop = () => {
    observer.disconnect();
    clearTimeout(deadline);
  };
  const deadline = setTimeout(stop, 30000);
  function sample() {
    const now = Math.round(performance.now());
    let count = 0;
    for (const link of links) {
      const entry = link.closest<HTMLElement>("[data-sidebar-entry], [data-rail-navigation]");
      if (entry?.dataset.sidebarEntry === "route:cron") {
        clock ??= now;
      } else if (entry?.dataset.railNavigation?.startsWith("nexus-agent-core/")) {
        count++;
      }
    }
    if (
      visible === undefined &&
      (count ||
        Array.from(buttons).some(
          (button) =>
            button.disabled && button.closest('[data-rail-navigation^="nexus-agent-core/"]'),
        ))
    ) {
      visible = now;
    }
    if (count && tools === undefined) {
      tools = now;
    }
    if (tools !== undefined && clock !== undefined) {
      stop();
      try {
        const payload = {
          type: "rail-ready",
          clockMs: clock,
          toolsMs: tools,
          visibleMs: visible ?? tools,
          count,
        };
        // WKScriptMessageHandler takes one argument.
        // oxlint-disable-next-line unicorn/require-post-message-target-origin
        bridge?.postMessage(payload);
      } catch {
        // The native window may already have closed.
      }
    }
  }
  observer.observe(rail, { childList: true, subtree: true });
  sample();
  return stop;
}
