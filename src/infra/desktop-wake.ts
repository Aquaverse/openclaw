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

// Share the desktop clock across the scheduler and lazy runner. Listeners only
// move active timers, never restart work or carry results between invocations.
const clock = resolveGlobalSingleton(Symbol.for("openclaw.desktop.cron-clock"), () => ({
  listeners: new Set<(from: number, to: number) => void>(),
  timer: undefined as NodeJS.Timeout | undefined,
  wall: 0,
  cpu: { user: 0, system: 0 },
}));
const sampleMs = 1_000;

// A due execution deadline can run before the regular Gateway thaw poll.
// Use the same missed-tick and CPU criteria as server-maintenance.
export function pollCronDesktopClock() {
  if (!clock.timer) {
    return;
  }
  const now = Date.now();
  const elapsed = now - clock.wall;
  if (elapsed < sampleMs && elapsed >= 0) {
    return;
  }
  const cpu = process.cpuUsage();
  const busyMs = (cpu.user - clock.cpu.user + cpu.system - clock.cpu.system) / 1000;
  const from = clock.wall + sampleMs;
  clock.wall = now;
  clock.cpu = cpu;
  if (now - from >= 45_000 && busyMs < elapsed / 2) {
    for (const listener of clock.listeners) {
      listener(from, now);
    }
  }
}

export function observeCronDesktopSleep(listener: (from: number, to: number) => void) {
  if (process.env.OPENCLAW_LAUNCHD_LABEL !== "ai.pepio") {
    return;
  }
  pollCronDesktopClock();
  if (!clock.timer) {
    clock.wall = Date.now();
    clock.cpu = process.cpuUsage();
    clock.timer = setInterval(pollCronDesktopClock, sampleMs);
    clock.timer.unref();
  }
  clock.listeners.add(listener);
  return () => {
    clock.listeners.delete(listener);
    if (!clock.listeners.size) {
      clearInterval(clock.timer);
      clock.timer = undefined;
    }
  };
}
