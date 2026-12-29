// @vitest-environment node
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createGatewayEvent,
  createGatewayStoreTestStore,
  GATEWAY_STORE_TEST_HELLO,
  stubGatewayStoreTestGlobals,
} from "../../app/gateway-store.test-support.ts";
import { requestResult, transactionComplete } from "./control-ui-database.runtime.ts";
import { sessionPrivacyNotices } from "./privacy-notices.ts";

const session = { key: "agent:main:chat", sessionId: "session-1", piiShowReplacements: true };
const incognito = { ...session, key: "agent:main:dashboard:incognito-private" };
let store: ReturnType<typeof createGatewayStoreTestStore>;

function login(recoveryScope?: string, profile?: string) {
  store.gateway.start();
  const client = store.current();
  client.testOptions.onHello?.({
    ...GATEWAY_STORE_TEST_HELLO,
    auth: { role: "operator", scopes: [], recoveryScope },
    snapshot: {
      presence: profile ? [{ ts: 0, instanceId: client.instanceId, user: { id: profile } }] : [],
    },
  });
}

function receive(runId: string, original: string, target = session) {
  store.current().testOptions.onEvent?.(
    createGatewayEvent("chat.privacy", {
      sessionKey: target.key,
      sessionId: target.sessionId,
      runId,
      notice: { replacements: [{ type: "EMAIL", original, surrogate: "alias@example.org" }] },
    }),
  );
}

function read(runId: string, target = session) {
  return sessionPrivacyNotices(store.gateway, target)?.forRun(runId)?.replacements[0]?.original;
}

beforeEach(() => {
  stubGatewayStoreTestGlobals();
  vi.stubGlobal("indexedDB", new IDBFactory());
  store = createGatewayStoreTestStore();
});

afterEach(async () => {
  store.gateway.stop();
  await vi.dynamicImportSettled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("unlocks only the signed-in account and profile, including when the same reply id is reused", async () => {
  for (const [account, profile, original] of [
    ["first", "one", "first@example.org"],
    ["second", "one", "second@example.org"],
    ["first", "two", "third@example.org"],
  ] as const) {
    login(account, profile);
    expect(read("turn")).toBeUndefined();
    receive("turn", original);
    expect(read("turn")).toBe(original);
    const view = sessionPrivacyNotices(store.gateway, session);
    store.gateway.stop();
    expect(view?.forRun("turn")).toBeUndefined();
    expect(read("turn")).toBeUndefined();
  }
  await vi.dynamicImportSettled();
  login("first", "one");
  await expect.poll(() => read("turn")).toBe("first@example.org");
  expect(read("turn", { ...session, piiShowReplacements: false })).toBeUndefined();
  expect(read("turn", { ...session, sessionId: "new-session" })).toBeUndefined();
  store.gateway.stop();
  login("second", "one");
  await expect.poll(() => read("turn")).toBe("second@example.org");
});

it("retains 32 distinct encrypted turns in arrival order and ignores a damaged record", async () => {
  login("first");
  for (let index = 0; index < 32; index++) {
    receive("turn-" + index, "reader@example.org");
  }
  receive("turn-0", "updated@example.org");
  receive("turn-32", "latest@example.org");
  await vi.dynamicImportSettled();
  store.gateway.stop();
  login("first");
  await expect.poll(() => read("turn-32")).toBe("latest@example.org");
  expect(read("turn-0")).toBe("updated@example.org");
  expect(read("turn-1")).toBeUndefined();
  expect(read("turn-2")).toBe("reader@example.org");
  store.gateway.stop();

  const db = await requestResult(indexedDB.open("openclaw-chat-privacy"));
  try {
    const tx = db.transaction(["logs", "keys"], "readwrite");
    const logs = tx.objectStore("logs");
    const [key, owner, entries] = await Promise.all([
      requestResult(tx.objectStore("keys").getAll()).then((keys) => keys[0]),
      requestResult(logs.getAllKeys()).then((owners) => owners[0]),
      requestResult(logs.getAll()).then((rows) => rows[0]),
    ]);
    expect(key).toMatchObject({ extractable: false, algorithm: { name: "AES-GCM", length: 256 } });
    expect(entries).toHaveLength(32);
    expect(JSON.stringify([owner, entries])).not.toMatch(/@example|turn-|agent:main|first/);
    const last = entries.at(-1);
    expect(last.ciphertext).toBeInstanceOf(ArrayBuffer);
    expect(new TextDecoder().decode(last.ciphertext)).not.toContain("@example.org");
    const damaged = new DataView(last.ciphertext);
    damaged.setUint8(0, damaged.getUint8(0) ^ 1);
    logs.put(entries, owner);
    await transactionComplete(tx);
  } finally {
    db.close();
  }
  login("first");
  await expect.poll(() => read("turn-0")).toBe("updated@example.org");
  expect(read("turn-32")).toBeUndefined();
});

it("waits for the current profile and never delivers a pending event to a new login", async () => {
  const startPending = () => {
    store.gateway.start();
    const client = store.current();
    client.request.mockResolvedValue({ profile: { id: "one", emails: [] } });
    client.testOptions.onHello?.({
      ...GATEWAY_STORE_TEST_HELLO,
      auth: { role: "operator", scopes: ["operator.read"], recoveryScope: "first" },
    });
    expect(store.gateway.snapshot.selfUser).toBeUndefined();
    receive("turn", "early@example.org");
    expect(read("turn")).toBeUndefined();
    return store.gateway.loadSelfProfile();
  };
  const retired = startPending();
  store.gateway.stop();
  login("second", "one");
  await retired;
  expect(read("turn")).toBeUndefined();
  store.gateway.stop();
  await startPending();
  expect(read("turn")).toBe("early@example.org");
  await vi.dynamicImportSettled();
  store.gateway.stop();
  login("first", "one");
  await expect.poll(() => read("turn")).toBe("early@example.org");
});

it("keeps unscoped and incognito events in memory only", async () => {
  login();
  receive("turn", "unscoped@example.org");
  expect(read("turn")).toBe("unscoped@example.org");
  store.gateway.stop();
  login("first");
  receive("turn", "incognito@example.org", incognito);
  expect(read("turn", incognito)).toBe("incognito@example.org");
  await vi.dynamicImportSettled();
  expect(await indexedDB.databases()).toEqual([]);
});

it("keeps the live record without a plaintext fallback if Web Crypto is unavailable", async () => {
  login("first");
  vi.stubGlobal("crypto", undefined);
  const localWrites = vi.spyOn(localStorage, "setItem");
  const tabWrites = vi.spyOn(sessionStorage, "setItem");
  receive("turn", "reader@example.org");
  expect(read("turn")).toBe("reader@example.org");
  await vi.dynamicImportSettled();
  expect(await indexedDB.databases()).toEqual([]);
  expect(JSON.stringify([localWrites.mock.calls, tabWrites.mock.calls])).not.toContain(
    "@example.org",
  );
});
