import type { CronServiceContract } from "../cron/service-contract.js";
import type { GatewayRequestContext } from "../gateway/server-methods/types.js";
import { scheduleSnapshot } from "./alert-schedules.js";
import {
  captureWorkspaceLogin,
  endDevSession,
  lockDesktopWorkspace,
  onWorkspaceBindingChange,
  workspaceCatalogSession,
} from "./browser-login.js";
import { deviceId } from "./enterprise-login.js";
import { createInstanceReporter, type InstanceSnapshot } from "./instance-reporter.js";

type Reporter = Pick<ReturnType<typeof createInstanceReporter>, "stop" | "record" | "changed"> & {
  start(): void;
};
type Session = NonNullable<ReturnType<typeof workspaceCatalogSession>>;

async function openDesktopReporter(
  directory: string,
  session: Session,
  current: () => boolean,
  snapshot: InstanceSnapshot,
) {
  const { owner, accounts } = session;
  const grant = owner.reporting;
  if (!grant || owner.accountOrigin !== accounts || new URL(accounts).protocol !== "https:") {
    return;
  }
  const device = await deviceId(directory, false);
  if (!device || !current()) {
    return;
  }
  const reporter = createInstanceReporter({
    device,
    current,
    snapshot,
    request: (route, body, signal) =>
      fetch(new URL("/v1/instances/" + route, accounts), {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: "Instance " + grant.instance + ":" + grant.proof,
        },
        body: JSON.stringify(body),
      }),
  });
  function revoked(receipt?: string) {
    // A late response from an old login cannot lock its replacement. Only
    // an authenticated revocation, never a proxy or HTTP error, signs out.
    if (!current()) {
      return;
    }
    lockDesktopWorkspace();
    if (receipt) {
      void fetch(new URL("/v1/instances/logout-ack", accounts), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: device, receipt }),
      })
        .then((response) => {
          if (!response.ok) {
            console.warn("[AskPepio] Remote logout acknowledgement rejected.");
          }
        })
        .catch(() => console.warn("[AskPepio] Could not acknowledge remote logout."));
    }
  }
  return { ...reporter, start: () => reporter.start(revoked) };
}

export function bindWorkspaceReporting(
  directory: string,
  cron: CronServiceContract,
  getContext: () => GatewayRequestContext | undefined,
  enabled: boolean,
) {
  const dev =
    process.env.ASKPEPIO_DEV_WEB_MANAGED === "1" &&
    process.env.OPENCLAW_PROFILE === "dev" &&
    Boolean(process.env.OPENCLAW_STATE_DIR);
  const sameLogin = captureWorkspaceLogin();
  let stopped = false;
  let started = false;
  let binding: Session["owner"] | undefined;
  let reporter: Reporter | undefined;

  function sameGrant(left: Session["owner"] | undefined, right: Session["owner"]) {
    return (
      left &&
      left.reporting?.proof === right.reporting?.proof &&
      left.reporting?.instance === right.reporting?.instance &&
      left.accountOrigin === right.accountOrigin
    );
  }

  async function refresh() {
    if (stopped || !sameLogin()) {
      return;
    }
    const session = workspaceCatalogSession();
    if (!session) {
      return;
    }
    const { owner } = session;
    if (sameGrant(binding, owner) && binding?.reporting?.language === owner.reporting?.language) {
      return;
    }
    reporter?.stop();
    reporter = undefined;
    binding = owner;
    const current = () =>
      !stopped &&
      binding === owner &&
      sameLogin() &&
      Boolean(sameGrant(workspaceCatalogSession()?.owner, owner));
    const snapshot = async () => {
      const language =
        owner.reporting?.language ??
        (Intl.DateTimeFormat().resolvedOptions().locale.startsWith("zh") ? "zh-CN" : "en");
      if (!enabled) {
        return { language, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, plans: [] };
      }
      const context = getContext();
      if (!context) {
        throw new Error("Scheduler context unavailable");
      }
      return scheduleSnapshot(cron, context, language);
    };
    let next: Reporter | undefined;
    if (dev) {
      const { openDevInstance } = await import("./dev-instance.js");
      const client = await openDevInstance(directory, session.accounts, owner, snapshot, current);
      const revoked = (receipt?: string) => {
        if (current()) {
          void endDevSession(receipt)
            .then(() => process.kill(process.pid, "SIGTERM"))
            .catch(() => console.warn("[AskPepio] Could not close revoked session."));
        }
      };
      next = client && { ...client, start: () => client.start(revoked) };
    } else {
      next = await openDesktopReporter(directory, session, current, snapshot);
    }
    if (current()) {
      reporter = next;
      if (started) {
        reporter?.start();
      }
    } else {
      next?.stop();
    }
  }
  const update = () =>
    refresh().catch(() => {
      console.warn("[AskPepio] Could not start instance reporting.");
    });
  const unsubscribe = onWorkspaceBindingChange(() => void update());
  return {
    // Keep startup recovery runs, but only advertise a ready scheduler after
    // its startup and watcher reconciliation have actually succeeded.
    prepared: update(),
    start() {
      started = true;
      reporter?.start();
    },
    record(event: Parameters<Reporter["record"]>[0]) {
      reporter?.record(event);
    },
    changed() {
      reporter?.changed();
    },
    stop() {
      stopped = true;
      unsubscribe();
      reporter?.stop();
    },
  };
}
