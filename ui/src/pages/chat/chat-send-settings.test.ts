/* @vitest-environment jsdom */

import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { createDeferred } from "../../../../test/helpers/promise.js";
import type { SessionsListResult, SessionsPatchResult } from "../../api/types.ts";
import {
  createResolvedModelPatch,
  createSessionsListResult,
} from "../../test-helpers/chat-model.ts";
import { sessionMutationGatewayHello } from "../../test-helpers/gateway-methods.ts";
import { createStorageMock } from "../../test-helpers/storage.ts";
import { waitForFast } from "../../test-helpers/wait-for.ts";
import { expectRpc, makeChatHost, requestCalls } from "./chat-host.test-support.ts";
import { handleSendChat } from "./chat-send-submit.ts";
import { switchChatModel, switchChatSetting } from "./chat-session.ts";
import {
  getPendingChatPickerPatch,
  prepareChatPickerPatch,
  readDeferredChatPiiReplace,
  setDeferredChatPiiReplace,
} from "./chat-settings-patches.ts";

afterEach(() => vi.unstubAllGlobals());
beforeEach(() => vi.stubGlobal("sessionStorage", createStorageMock()));
const defaults = { defaultAgentId: "main", mainKey: "main", mainSessionKey: "agent:main:main" };
const hello = { ...sessionMutationGatewayHello(), snapshot: { sessionDefaults: defaults } };
const model = "gpt-5.6-luna";
function modelHost(
  overrides: Parameters<typeof makeChatHost>[0] & { requestHandlers: Record<string, unknown> },
) {
  const host = makeChatHost({ sessionKey: "main", hello, ...overrides });
  onTestFinished(() => host.sessions.dispose());
  return host;
}

it("does not patch the model for a locked session", async () => {
  const sessionsResult = createSessionsListResult({ model: "gpt-5.5" });
  Object.assign(sessionsResult.sessions[0]!, {
    key: "agent:main:main",
    modelSelectionLocked: true,
  });
  const host = modelHost({ requestHandlers: {}, sessionsResult });

  await expect(switchChatModel(host, "openai/gpt-5.4")).resolves.toBe(false);
  expect(host.request).not.toHaveBeenCalled();
});

it("sends without waiting for the background roster", async () => {
  const message = "send without changing a picker";
  const roster = createDeferred<SessionsListResult>();
  const host = modelHost({
    sessionKey: "agent:main",
    hello: sessionMutationGatewayHello(),
    requestHandlers: {
      "sessions.list": () => roster.promise,
      "chat.send": { status: "started" },
    },
    chatMessage: message,
  });
  const refresh = host.sessions.refresh({ force: true });
  try {
    expect(getPendingChatPickerPatch(host, host.sessionKey)).toBeUndefined();
    await handleSendChat(host);
    expect(host.request.mock.calls.some(([method]) => method === "sessions.patch")).toBe(false);
    expectRpc(host.request, "chat.send", expect.objectContaining({ message }));
  } finally {
    roster.resolve(createSessionsListResult());
    await refresh;
  }
});

it.each([true, false, "body", "attachments"] as const)(
  "persists a new conversation PII draft (%s) before its first message",
  async (piiReplace) => {
    const patch = createDeferred<SessionsPatchResult>();
    const sessionsResult = createSessionsListResult();
    sessionsResult.sessions = [];
    const host = modelHost({
      requestHandlers: {
        "sessions.patch": () => patch.promise,
        "sessions.list": sessionsResult,
        "chat.send": { status: "started" },
      },
      sessionsResult,
      chatMessage: "send with redaction",
    });
    setDeferredChatPiiReplace(host, host.sessionKey, piiReplace, "main");
    expect(readDeferredChatPiiReplace(host, host.sessionKey)).toBe(piiReplace);

    const send = handleSendChat(host);
    await waitForFast(() => expect(host.chatQueue[0]?.sendState).toBe("waiting-model"));
    await waitForFast(() =>
      expect(requestCalls(host.request, "sessions.patch")[0]?.[1]).toMatchObject({
        key: host.sessionKey,
        piiReplace,
      }),
    );
    expect(readDeferredChatPiiReplace(host, host.sessionKey)).toBe(piiReplace);
    expect(host.request.mock.calls.some(([method]) => method === "chat.send")).toBe(false);

    patch.resolve({
      ok: true,
      key: host.sessionKey,
      path: "",
      entry: { sessionId: "main", piiReplace },
    });
    await waitForFast(() => expectRpc(host.request, "chat.send"));
    await send;
    expect(readDeferredChatPiiReplace(host, host.sessionKey)).toBeUndefined();
  },
);

it("waits for re-enabling body protection when a disable is still pending", async () => {
  const first = createDeferred<SessionsPatchResult>();
  const last = createDeferred<SessionsPatchResult>();
  const sessionsResult = createSessionsListResult();
  Object.assign(sessionsResult.sessions[0]!, { sessionId: "main", piiReplace: "body" });
  const host = modelHost({
    sessionsResult,
    chatMessage: "send after enabling protection",
    requestHandlers: {
      "sessions.patch": ({ piiReplace }: { piiReplace: boolean | string }) =>
        piiReplace === false ? first.promise : last.promise,
      "sessions.list": sessionsResult,
      "chat.send": { status: "started" },
    },
  });

  const disable = switchChatSetting(host, { kind: "piiReplace", value: false });
  await waitForFast(() =>
    expect(requestCalls(host.request, "sessions.patch")[0]?.[1]).toMatchObject({
      piiReplace: false,
    }),
  );
  const enable = switchChatSetting(host, { kind: "piiReplace", value: "body" });
  const send = handleSendChat(host);
  first.resolve({
    ok: true,
    key: "main",
    path: "",
    entry: { sessionId: "main", piiReplace: false },
  });
  await expect(disable).resolves.toBe(true);
  await waitForFast(() =>
    expect(requestCalls(host.request, "sessions.patch")[1]?.[1]).toMatchObject({
      piiReplace: "body",
    }),
  );
  expect(requestCalls(host.request, "chat.send")).toHaveLength(0);
  last.resolve({
    ok: true,
    key: "main",
    path: "",
    entry: { sessionId: "main", piiReplace: "body" },
  });
  await expect(enable).resolves.toBe(true);
  await send;
  expectRpc(host.request, "chat.send");
});

it("materializes one PII draft once while the first session patch is pending", async () => {
  const patch = createDeferred<SessionsPatchResult>();
  const sessionsResult = createSessionsListResult();
  sessionsResult.sessions = [];
  const host = modelHost({
    requestHandlers: {
      "sessions.patch": () => patch.promise,
      "sessions.list": sessionsResult,
    },
    sessionsResult,
  });
  setDeferredChatPiiReplace(host, host.sessionKey, true, "main");

  const first = prepareChatPickerPatch(host, host.sessionKey, "main");
  const second = prepareChatPickerPatch(host, host.sessionKey, "main");

  expect(second).toBe(first);
  expect(requestCalls(host.request, "sessions.patch")).toHaveLength(1);
  patch.resolve({
    ok: true,
    key: host.sessionKey,
    path: "",
    entry: { sessionId: "main", piiReplace: true },
  });
  await expect(first).resolves.toBe(true);
  expect(readDeferredChatPiiReplace(host, host.sessionKey)).toBeUndefined();
});

it("retains a new-conversation PII draft when its session patch fails", async () => {
  const sessionsResult = createSessionsListResult();
  sessionsResult.sessions = [];
  const host = modelHost({
    requestHandlers: {
      "sessions.patch": () => Promise.reject(new Error("patch unavailable")),
      "sessions.list": sessionsResult,
    },
    sessionsResult,
  });
  setDeferredChatPiiReplace(host, host.sessionKey, "attachments", "main");

  await expect(prepareChatPickerPatch(host, host.sessionKey, "main")).resolves.toBe(false);

  expect(readDeferredChatPiiReplace(host, host.sessionKey)).toBe("attachments");
});

it.each(["success", "failure"] as const)(
  "settles picker %s before later refresh",
  async (outcome) => {
    const patch = createDeferred<SessionsPatchResult>();
    const reconciliation = createDeferred<SessionsListResult>();
    const unrelated = createDeferred<SessionsListResult>();
    const initial = createSessionsListResult({ model: "gpt-5", modelOverrideSource: "user" });
    initial.sessions[0]!.sessionId = "main";
    const result = createSessionsListResult({ model, modelOverrideSource: "user" });
    const rosters = [initial, reconciliation.promise, unrelated.promise];
    const list = vi.fn(() => rosters.shift() ?? unrelated.promise);
    const host = modelHost({
      requestHandlers: {
        "sessions.patch": () => patch.promise,
        "sessions.list": list,
        "chat.send": { status: "started" },
      },
      chatMessage: "use my confirmed model",
    });
    await host.sessions.refresh({ agentId: "main", force: true });
    const selection = switchChatModel(host, `openai/${model}`);
    const send = handleSendChat(host, undefined, undefined, new Event("submit"));
    let later: Promise<void> | undefined;
    try {
      await waitForFast(() => expect(host.chatQueue[0]?.sendState).toBe("waiting-model"));
      expect(host.request.mock.calls.some(([method]) => method === "chat.send")).toBe(false);
      patch.resolve(createResolvedModelPatch(model, "openai"));
      await waitForFast(() => expect(list).toHaveBeenCalledTimes(2));
      later = host.sessions.refresh({ force: true, backgroundHydrate: true });
      if (outcome === "failure") {
        reconciliation.reject(new Error("Roster refresh unavailable"));
      } else {
        reconciliation.resolve(result);
      }
      await waitForFast(() => expect(list).toHaveBeenCalledTimes(3));
      await waitForFast(() =>
        expect(host.request.mock.calls.some(([method]) => method === "chat.send")).toBe(true),
      );
      await expect(selection).resolves.toBe(true);
      await send;
      expect(host.sessions.state.modelOverrides.main).toBeUndefined();
      expect(host.sessions.state.result?.sessions[0]?.model).toBe(model);
      if (outcome === "failure") {
        expect(host.sessions.state.error).toBe("Roster refresh unavailable");
      }
    } finally {
      patch.resolve(createResolvedModelPatch(model, "openai"));
      reconciliation.resolve(result);
      unrelated.resolve(result);
      await Promise.allSettled([selection, send, later]);
    }
  },
);
