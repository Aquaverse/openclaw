/* @vitest-environment jsdom */
import { expect, it, vi, onTestFinished } from "vitest";
import { registerControlUiReloadGuard } from "./document-reload-guard.ts";
import { nativeGatewayRecovery, observeDesktopRail } from "./native-gateway-recovery.ts";

function setup() {
  vi.useFakeTimers();
  const reload = vi.fn(),
    postMessage = vi.fn();
  const host = Object.create(window, {
    location: { value: { hostname: "127.0.0.1", reload } },
    webkit: { value: { messageHandlers: { openclawCommands: { postMessage } } } },
    sessionStorage: { value: window.sessionStorage },
  });
  onTestFinished(() => {
    vi.useRealTimers();
    window.sessionStorage.clear();
  });
  const recovery = nativeGatewayRecovery(host, document)!;
  const state = { phase: "reconnecting" as const, lastErrorCode: null };
  recovery.sync({ ...state, phase: "connected" }, 1);
  recovery.sync(state, 1);
  const tick = () => {
    vi.advanceTimersByTime(10000);
    return recovery.recover(state, false);
  };
  return { recovery, reload, state, tick, postMessage, host };
}
it("only reloads once after repeated verified transport failures", () => {
  const { tick, reload, state, recovery, host } = setup();
  expect(tick()).toBe("retry");
  expect(tick()).toBe("retry");
  expect(tick()).toBe("reload");
  const next = nativeGatewayRecovery(host, document)!;
  next.sync(state, undefined);
  for (let i = 0; i < 4; i++) {
    vi.advanceTimersByTime(10000);
    next.recover(state, false);
  }
  expect(reload).toHaveBeenCalledOnce();
  recovery.sync({ ...state, phase: "connected" }, 1);
});
it("preserves drafts and resets escalation at an account boundary", () => {
  const { tick, reload, state, recovery, postMessage } = setup();
  const unregister = registerControlUiReloadGuard(
    () => false,
    () => {},
  );
  onTestFinished(unregister);
  tick();
  tick();
  expect(tick()).toBe("retry");
  unregister();
  const draft = document.createElement("textarea");
  draft.value = "unsent";
  document.body.append(draft);
  onTestFinished(() => draft.remove());
  expect(tick()).toBe("retry");
  draft.remove();
  recovery.sync(state, 2);
  recovery.sync(state, 2);
  expect(tick()).toBe("retry");
  recovery.sync({ ...state, phase: "connected" }, 2);
  expect(reload).not.toHaveBeenCalled();
  expect(postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ stage: "connected", attempts: 1 }),
  );
});
it("leaves startup, reauthentication, busy gateways and scheduled restarts alone", () => {
  const { tick, state, recovery } = setup();
  for (const update of [
    { phase: "connecting" as const },
    { lastErrorCode: "AUTH_TOKEN_MISMATCH" },
    { lastErrorCode: "GATEWAY_BUSY" },
    { restartPending: true },
  ]) {
    recovery.sync({ ...state, ...update }, 1);
    expect(tick()).toBe("wait");
  }
});

it("does not reload with a pending bootstrap credential, queued intent or approval", () => {
  const { tick, reload, recovery, state } = setup();
  tick();
  tick();
  vi.advanceTimersByTime(10000);
  expect(recovery.recover(state, true)).toBe("retry");
  vi.advanceTimersByTime(10000);
  expect(recovery.recover({ ...state, deferredIntentCount: 1 }, false)).toBe("retry");
  const approval = document.createElement("dialog");
  approval.open = true;
  document.body.append(approval);
  onTestFinished(() => approval.remove());
  expect(tick()).toBe("retry");
  expect(reload).not.toHaveBeenCalled();
});

it("times a connected suspension through readiness without escalating or crossing accounts", () => {
  const { recovery, state, postMessage, tick, reload } = setup();
  const paused = { ...state, phase: "connected" as const, suspensionPhase: "prepared" as const };
  recovery.sync(paused, 1);
  expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ stage: "paused" }));
  expect(tick()).toBe("wait");
  recovery.sync(paused, 1);
  vi.advanceTimersByTime(14000);
  recovery.sync({ ...paused, suspensionPhase: "accepting" }, 1);
  expect(postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ stage: "connected", elapsedMs: 24000 }),
  );
  recovery.sync(paused, 1);
  postMessage.mockClear();
  recovery.sync({ ...paused, suspensionPhase: "accepting" }, 2);
  expect(postMessage).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});

it("continues socket retries while a plugin dialog, rich draft or pending file is present", () => {
  const { tick, reload } = setup();
  tick();
  tick();
  const editor = document.body.appendChild(document.createElement("div"));
  const file = document.body.appendChild(document.createElement("input"));
  onTestFinished(() => {
    editor.remove();
    file.remove();
  });
  editor.setAttribute("role", "dialog");
  expect(tick()).toBe("retry");
  editor.removeAttribute("role");
  editor.setAttribute("contenteditable", "true");
  editor.textContent = "unsent";
  expect(tick()).toBe("retry");
  editor.textContent = "";
  file.type = "file";
  Object.defineProperty(file, "files", { value: [new File(["test"], "sample.txt")] });
  expect(tick()).toBe("retry");
  expect(reload).not.toHaveBeenCalled();
  file.remove();
  expect(tick()).toBe("reload");
});

it("reports the rail gap once for live links and ignores recovery placeholders", async () => {
  const { host, postMessage } = setup();
  postMessage.mockClear();
  const rail = document.createElement("nav");
  rail.innerHTML =
    '<div data-sidebar-entry="route:cron"><a></a></div><div data-rail-navigation="nexus-agent-core/work"><button disabled></button></div>';
  const stop = observeDesktopRail(host, rail);
  expect(postMessage).not.toHaveBeenCalled();
  vi.advanceTimersByTime(171);
  rail.lastElementChild?.append(document.createElement("a"));
  await Promise.resolve();
  expect(postMessage).toHaveBeenCalledOnce();
  const [event] = postMessage.mock.calls[0]!;
  expect(event.visibleMs).toBe(event.clockMs);
  expect(event.toolsMs - event.clockMs).toBe(171);
  stop?.();
});
