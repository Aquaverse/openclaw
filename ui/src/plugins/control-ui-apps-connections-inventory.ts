import type { ApplicationGatewaySnapshot } from "../app/context.ts";

// The retained page can be presented while its gateway subscription is still
// loading accounts. Join those reads and reveal the first complete inventory
// together, but never let one unresponsive integration hide the others.
export function createConnectionsInventory(options: {
  setReady: (ready: boolean) => void;
  resetLogin: () => void;
  clearAccounts: () => void;
  sync: (snapshot: ApplicationGatewaySnapshot) => Promise<void> | void;
  verify: () => Promise<void> | void;
  read: () => Promise<unknown>[];
}) {
  let previous: Pick<ApplicationGatewaySnapshot, "client" | "phase" | "hello"> | undefined;
  let userId: string | undefined;
  let pending: Promise<unknown> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let revealed = false;
  let verifying: Promise<void> | undefined;
  function reveal() {
    clearTimeout(deadline);
    revealed = true;
    options.setReady(true);
  }
  function invalidate() {
    pending = undefined;
    verifying = undefined;
    clearTimeout(deadline);
  }
  function refresh(verification: Promise<void> | void) {
    // GitHub has its own card and independent request ownership. A slow probe
    // must not gate the display of mail accounts or connected channels.
    verifying = verification ?? undefined;
    void verification
      ?.catch(() => {})
      .finally(() => {
        if (verifying === verification) {
          verifying = undefined;
        }
      });
    const reads = Promise.allSettled(options.read());
    pending = reads;
    void reads.then(() => {
      if (pending === reads) {
        pending = undefined;
        if (!revealed) {
          reveal();
        }
      }
    });
  }
  function apply(snapshot: ApplicationGatewaySnapshot) {
    const { client, phase, hello } = snapshot;
    const nextUser = snapshot.selfUser?.id ?? undefined;
    if (
      previous &&
      previous.client === client &&
      previous.phase === phase &&
      previous.hello === hello &&
      userId === nextUser
    ) {
      return;
    }
    // A reconnect rotates connId without changing the client or account. A late
    // profile on the same authenticated connection adopts the in-progress login.
    const changedOwner =
      previous &&
      (previous.client !== client ||
        (userId !== undefined && userId !== nextUser) ||
        (userId === undefined &&
          nextUser !== undefined &&
          previous.hello?.server?.connId !== hello?.server?.connId));
    invalidate();
    if (previous && (previous.hello !== hello || changedOwner)) {
      options.resetLogin();
    }
    if (changedOwner) {
      options.clearAccounts();
      revealed = false;
      options.setReady(false);
    }
    previous = { client, phase, hello };
    userId = nextUser;
    if (!revealed) {
      if (phase === "connected") {
        deadline = setTimeout(reveal, 600);
      } else {
        reveal();
      }
    }
    refresh(options.sync(snapshot));
  }
  return {
    apply,
    dispose: invalidate,
    present() {
      const verification = verifying ?? options.verify();
      if (!pending) {
        refresh(verification);
      }
    },
  };
}
