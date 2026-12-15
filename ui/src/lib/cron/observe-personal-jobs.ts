import type { ApplicationGateway } from "../../app/gateway.ts";
import { canCallGatewayMethod } from "../gateway-methods.ts";
import { isCronInventoryInvalidation } from "./inventory-connection.ts";
import { readCronInventory } from "./inventory.ts";

/** Observe the current account even when the Automations page is closed. */
export function observePersonalJobs(
  gateway: ApplicationGateway,
  publish: (present: boolean) => void,
) {
  let client: ApplicationGateway["snapshot"]["client"] = null;
  let revision = 0;
  const refresh = (invalidated = false) => {
    const snapshot = gateway.snapshot;
    const next = canCallGatewayMethod(snapshot, "cron.list", "operator.read")
      ? snapshot.client
      : null;
    if (client === next && !invalidated) return;
    if (client !== next) publish(false);
    client = next;
    const request = ++revision;
    if (!next) return;
    void readCronInventory(
      next,
      { compact: true, includeDisabled: true, limit: 1, offset: 0 },
      {
        canRead: () => request === revision,
      },
    ).then(
      (page) => {
        if (request === revision) publish(page.total > 0);
      },
      () => {
        // Keep the last confirmed result until the next inventory or connection update.
      },
    );
  };
  const stopConnection = gateway.subscribe(() => refresh());
  const stopEvents = gateway.subscribeEvents((event) => {
    if (isCronInventoryInvalidation(event, gateway.snapshot)) refresh(true);
  });
  refresh();
  return () => {
    revision++;
    stopEvents();
    stopConnection();
  };
}
