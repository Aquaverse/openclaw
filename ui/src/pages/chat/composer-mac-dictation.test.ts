// @vitest-environment jsdom
import { createComponent } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { cleanupSolid, mountSolid } from "../../test-helpers/mount-solid.ts";
import { waitForFast } from "../../test-helpers/wait-for.ts";
import { renderComposerVoiceButtonSolid } from "./components/chat-composer-controls.tsx";

afterEach(() => {
  cleanupSolid();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
it("syncs macOS Dictation with both stop controls and keeps the draft", async () => {
  const postMessage = vi.fn();
  vi.stubGlobal("webkit", { messageHandlers: { askPepioDictation: { postMessage } } });
  const shell = document.createElement("div");
  document.body.append(shell);
  const getUserMedia = vi.fn();
  vi.stubGlobal(
    "navigator",
    Object.defineProperty(Object.create(navigator), "mediaDevices", { value: { getUserMedia } }),
  );
  mountSolid(
    () =>
      createComponent(renderComposerVoiceButtonSolid, { connected: true, onToggleVoice: vi.fn() }),
    { container: shell },
  );
  const target = shell.querySelector("button")!;
  shell.classList.add("agent-chat__composer-shell");
  const input = document.createElement("textarea");
  input.dataset.composerMentions = "[]";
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
  notify(true, "other");
  await pressed(false);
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
  expect(postMessage).toHaveBeenCalledTimes(5);
  expect(input.value).toBe("existing draft");
  expect(getUserMedia).not.toHaveBeenCalled();
});
