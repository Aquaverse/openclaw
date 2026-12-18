import type { ApplicationGatewaySnapshot } from "../app/gateway.ts";

export const logoutPath = "/__askpepio/logout";

// The menu is destroyed on close. Retain its label only for the current live Gateway hello.
// null means no browser logout, "" means logout is supported but the email wasn't supplied.
export function createSidebarAccount(publish: (email: string | null) => void) {
  let hello: ApplicationGatewaySnapshot["hello"] = null;
  let pending: AbortController | undefined;
  let loaded = false;

  function sync(snapshot: ApplicationGatewaySnapshot | undefined, retry = false) {
    const next = snapshot?.phase === "connected" ? snapshot.hello : null;
    if (hello !== next) {
      pending?.abort();
      pending = undefined;
      hello = next;
      loaded = false;
      publish(null);
    } else if (!retry) {
      return;
    }
    if (
      !hello ||
      pending ||
      loaded ||
      !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)
    ) {
      return;
    }
    const request = new AbortController();
    pending = request;
    void fetch(logoutPath, {
      method: "HEAD",
      cache: "no-store",
      redirect: "error",
      signal: request.signal,
    })
      .then((response) => {
        if (
          request.signal.aborted ||
          !response.ok ||
          response.headers.get("X-AskPepio-Logout") !== "available"
        ) {
          return;
        }
        const email = decodeURIComponent(response.headers.get("X-AskPepio-Email") ?? "");
        loaded = Boolean(email);
        publish(email);
      })
      .catch(() => {
        // A later menu open can retry a failed startup probe.
      })
      .finally(() => {
        if (pending === request) {
          pending = undefined;
        }
      });
  }
  return { sync };
}
