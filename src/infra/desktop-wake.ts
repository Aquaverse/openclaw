import { resolveGlobalSingleton } from "../shared/global-singleton.js";

// The Gateway and lazy runner can load separate bundles. Share only the host
// clock sample, never account, provider or request state.
const wake = resolveGlobalSingleton(Symbol.for("openclaw.desktop.wake"), () => ({
  at: Number.NEGATIVE_INFINITY,
}));

export function recordDesktopWake() {
  if (process.env.OPENCLAW_LAUNCHD_LABEL === "ai.pepio") {
    wake.at = Date.now();
  }
}

export function isDesktopWakeRecent(windowMs: number) {
  const elapsed = Date.now() - wake.at;
  return process.env.OPENCLAW_LAUNCHD_LABEL === "ai.pepio" && elapsed >= 0 && elapsed < windowMs;
}
