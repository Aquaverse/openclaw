import { gatewayCredentialScope } from "@openclaw/gateway-client/browser";
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { isIncognitoSessionKey } from "../../../../src/shared/incognito-session-key.js";
import { createChangeListeners } from "../../../../src/shared/listeners.js";
import { parsePrivacyNotice, type PrivacyNotice } from "../../../../src/shared/privacy-notice.ts";
import { gatewayPresentationScope } from "../../app/gateway-presentation-scope.ts";
import type { ApplicationGateway } from "../../app/gateway.ts";

const LIMIT = 32;
const loadStore = () => import("./privacy-notice-store.runtime.ts");
const listeners = new WeakMap<ApplicationGateway, ReturnType<typeof createChangeListeners>>();
type NoticeCache = {
  scope: object;
  profileId?: string;
  owner?: string;
  byRun: Map<string, PrivacyNotice>;
  version: symbol;
  loadStarted: boolean;
};
const caches = new WeakMap<ApplicationGateway, NoticeCache>();

// Never use offline boot identity or a display name to unlock replacement details.
function currentCache(gateway: ApplicationGateway) {
  const { phase, hello, selfUser, client } = gateway.snapshot;
  if (phase !== "connected" || !hello || client?.offlineRecoveryRetired) {
    return undefined;
  }
  const account = hello.auth?.recoveryScope?.trim();
  // A new hello may precede users.self. Do not project the previous profile
  // or treat this pending identity as an explicitly profileless connection.
  if (account && selfUser === undefined) {
    return undefined;
  }
  const scope = account ? gatewayPresentationScope(gateway) : hello;
  const profileId = selfUser?.id;
  const previous = caches.get(gateway);
  if (previous?.scope === scope && previous.profileId === profileId) {
    return previous;
  }
  const cache: NoticeCache = {
    scope,
    profileId,
    owner: account
      ? JSON.stringify([gatewayCredentialScope(gateway.connection.gatewayUrl), account, profileId])
      : undefined,
    byRun: new Map(),
    version: Symbol("privacy notices"),
    loadStarted: false,
  };
  caches.set(gateway, cache);
  return cache;
}

export function clearPrivacyNotices(gateway: ApplicationGateway) {
  caches.delete(gateway);
}

export function subscribePrivacyNotices(gateway: ApplicationGateway, notify: () => void) {
  const changes = listeners.get(gateway) ?? createChangeListeners({ snapshot: true });
  listeners.set(gateway, changes);
  const stopChanges = changes.subscribe(notify);
  const stopIdentity = gateway.subscribe(notify);
  return () => {
    stopChanges();
    stopIdentity();
  };
}

function publish(gateway: ApplicationGateway, cache: NoticeCache) {
  cache.version = Symbol("privacy notices");
  listeners.get(gateway)?.publish();
}

function remember(entries: Map<string, PrivacyNotice>, key: string, value: PrivacyNotice) {
  entries.delete(key);
  entries.set(key, value);
  if (entries.size > LIMIT) {
    const oldest = entries.keys().next().value;
    if (oldest) {
      entries.delete(oldest);
    }
  }
}

async function restore(gateway: ApplicationGateway, cache: NoticeCache, owner: string) {
  cache.loadStarted = true;
  try {
    const stored = await (await loadStore()).loadPrivacyNotices(owner, LIMIT);
    if (!stored.size || caches.get(gateway) !== cache) {
      return;
    }
    if (currentCache(gateway) !== cache) {
      cache.loadStarted = false;
      return;
    }
    // A live event can arrive while IndexedDB is opening. It always wins.
    for (const [key, notice] of cache.byRun) {
      remember(stored, key, notice);
    }
    cache.byRun = stored;
    publish(gateway, cache);
  } catch {
    // Storage and Web Crypto may be unavailable in a restricted web view.
  }
}

export function consumePrivacyEvent(
  gateway: ApplicationGateway,
  event: { event: string; payload?: unknown },
) {
  if (event.event !== "chat.privacy") {
    return false;
  }
  const { sessionKey, sessionId, runId, notice } = asOptionalRecord(event.payload) ?? {};
  const parsed = parsePrivacyNotice(notice);
  if (
    parsed &&
    typeof sessionKey === "string" &&
    sessionKey &&
    typeof sessionId === "string" &&
    sessionId &&
    typeof runId === "string" &&
    runId
  ) {
    const key = JSON.stringify([sessionKey, sessionId, runId]);
    void receive(gateway, key, parsed, isIncognitoSessionKey(sessionKey));
  }
  return true;
}

async function receive(
  gateway: ApplicationGateway,
  key: string,
  notice: PrivacyNotice,
  incognito: boolean,
) {
  const { hello, selfUser } = gateway.snapshot;
  if (hello?.auth?.recoveryScope && selfUser === undefined) {
    // Join the handshake's in-flight profile lookup before choosing a durable owner.
    try {
      await gateway.loadSelfProfile();
    } catch {
      return;
    }
    if (gateway.snapshot.hello !== hello) {
      return;
    }
  }
  const cache = currentCache(gateway);
  if (!cache) {
    return;
  }
  remember(cache.byRun, key, notice);
  const { owner } = cache;
  if (owner && !incognito) {
    void loadStore()
      .then((store) => store.savePrivacyNotice(owner, key, notice, LIMIT))
      .catch(() => {});
  }
  publish(gateway, cache);
}

export function sessionPrivacyNotices(
  gateway: ApplicationGateway,
  session: { key: string; sessionId?: string; piiShowReplacements?: boolean },
) {
  if (!session.piiShowReplacements || !session.sessionId) {
    return undefined;
  }
  const cache = currentCache(gateway);
  if (!cache) {
    return undefined;
  }
  const { key, sessionId } = session;
  if (cache.owner && !cache.loadStarted && !isIncognitoSessionKey(key)) {
    void restore(gateway, cache, cache.owner);
  }
  return {
    version: cache.version,
    sessionId,
    forRun: (runId?: string) =>
      runId && caches.get(gateway) === cache && currentCache(gateway) === cache
        ? cache.byRun.get(JSON.stringify([key, sessionId, runId]))
        : undefined,
  };
}
