// @vitest-environment jsdom
import { createComponent } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { cleanupSolid, mountSolid } from "../../test-helpers/mount-solid.ts";
import { waitForFast } from "../../test-helpers/wait-for.ts";
import {
  createComposerContainer,
  createComposerProps,
  renderComposerInto,
  resetComposerFixture,
} from "./chat-composer.test-support.ts";
import { renderComposerVoiceButtonSolid } from "./components/chat-composer-controls.tsx";

let mediaDevicesDescriptor: PropertyDescriptor | undefined;

afterEach(async () => {
  cleanupSolid();
  document.body.replaceChildren();
  if (mediaDevicesDescriptor) {
    Object.defineProperty(navigator, "mediaDevices", mediaDevicesDescriptor);
    mediaDevicesDescriptor = undefined;
  } else {
    delete (navigator as Navigator & { mediaDevices?: MediaDevices }).mediaDevices;
  }
  await resetComposerFixture();
});
it("syncs macOS Dictation with both stop controls and keeps the draft", async () => {
  const postMessage = vi.fn();
  vi.stubGlobal("webkit", { messageHandlers: { askPepioDictation: { postMessage } } });
  const shell = document.createElement("div");
  document.body.append(shell);
  const input = document.createElement("textarea");
  const getUserMedia = vi.fn();
  mediaDevicesDescriptor = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  mountSolid(
    () =>
      createComponent(renderComposerVoiceButtonSolid, {
        getTextarea: () => input,
        connected: true,
        onToggleVoice: vi.fn(),
      }),
    { container: shell },
  );
  const target = shell.querySelector("button")!;
  input.value = "existing draft";
  shell.prepend(input);
  target.click();
  expect(document.activeElement).toBe(input);
  expect(postMessage).toHaveBeenCalledWith({ type: "start-dictation", id: expect.any(String) });
  const { id } = postMessage.mock.calls[0][0];
  const notify = (active: boolean, button = id) =>
    window.dispatchEvent(new CustomEvent("askpepio-dictation", { detail: { active, id: button } }));
  const pressed = (value: boolean) =>
    waitForFast(() => expect(target.getAttribute("aria-pressed")).toBe(String(value)));
  await waitForFast(() => expect(target.getAttribute("aria-busy")).toBe("true"));
  window.dispatchEvent(
    new CustomEvent("askpepio-dictation", { detail: { id, active: true, starting: true } }),
  );
  expect(target.querySelector(".btn__spinner")).not.toBeNull();
  // AppKit can send only an end notification. A second click must still stop.
  await pressed(true);
  target.click();
  expect(postMessage).toHaveBeenLastCalledWith({ type: "stop-dictation", id });
  notify(false);
  await pressed(false);
  target.click();
  notify(true, "other");
  await waitForFast(() => expect(target.hasAttribute("aria-busy")).toBe(false));
  await pressed(true);
  notify(true);
  await pressed(true);
  target.click();
  expect(postMessage).toHaveBeenLastCalledWith({ type: "stop-dictation", id });
  notify(false);
  await pressed(false);
  target.click();
  notify(true);
  await pressed(true);
  target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
  notify(false); // AppKit may finish dictation between pointerdown and click.
  await pressed(false);
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  expect(postMessage).toHaveBeenLastCalledWith({ type: "stop-dictation", id });
  notify(false);
  await pressed(false);
  target.click();
  expect(postMessage).toHaveBeenLastCalledWith({ type: "start-dictation", id });
  notify(true);
  await pressed(true);
  notify(false); // macOS blue button at the caret
  await pressed(false);
  expect(postMessage).toHaveBeenCalledTimes(7);
  expect(input.value).toBe("existing draft");
  expect(getUserMedia).not.toHaveBeenCalled();
});

it("keeps native dictation active when the conversation composer is replaced", async () => {
  const postMessage = vi.fn();
  vi.stubGlobal("webkit", { messageHandlers: { askPepioDictation: { postMessage } } });
  const shell = document.createElement("div");
  document.body.append(shell);
  shell.classList.add("agent-chat__composer-shell");
  const input = document.createElement("textarea");
  input.dataset.composerMentions = "[]";
  shell.append(input);
  const first = mountSolid(
    () =>
      createComponent(renderComposerVoiceButtonSolid, {
        getTextarea: () => input,
        connected: true,
      }),
    { container: shell },
  );
  const firstButton = shell.querySelector("button")!;
  firstButton.click();
  const firstId = postMessage.mock.calls[0][0].id;
  window.dispatchEvent(
    new CustomEvent("askpepio-dictation", { detail: { id: firstId, active: true } }),
  );
  await waitForFast(() => expect(firstButton.getAttribute("aria-pressed")).toBe("true"));

  first.unmount();
  const history = document.body.appendChild(createComposerContainer());
  renderComposerInto(
    history,
    createComposerProps({
      sessionKey: "agent:main:dashboard:history",
      onToggleRealtimeTalk: vi.fn(),
    }),
  );
  const historyInput = history.querySelector("textarea")!;
  const secondButton = history.querySelector<HTMLButtonElement>(
    ".chat-talk-control button[aria-pressed]",
  )!;
  await waitForFast(() => expect(secondButton.getAttribute("aria-pressed")).toBe("true"));
  secondButton.click();
  expect(postMessage).toHaveBeenLastCalledWith({
    type: "stop-dictation",
    id: expect.any(String),
  });
  window.dispatchEvent(
    new CustomEvent("askpepio-dictation", { detail: { id: firstId, active: false } }),
  );
  await waitForFast(() => expect(secondButton.getAttribute("aria-pressed")).toBe("false"));
  secondButton.click();
  expect(document.activeElement).toBe(historyInput);
  const historyId = postMessage.mock.calls.at(-1)?.[0].id;
  expect(postMessage).toHaveBeenLastCalledWith({ type: "start-dictation", id: historyId });
  await waitForFast(() =>
    expect(secondButton.classList.contains("chat-send-btn--dictating")).toBe(true),
  );
  secondButton.click();
  expect(postMessage).toHaveBeenLastCalledWith({ type: "stop-dictation", id: historyId });
  window.dispatchEvent(
    new CustomEvent("askpepio-dictation", { detail: { id: historyId, active: false } }),
  );
  await waitForFast(() => expect(secondButton.getAttribute("aria-pressed")).toBe("false"));
});
