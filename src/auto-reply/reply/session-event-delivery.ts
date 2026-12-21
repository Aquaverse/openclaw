import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import type { ReplyPayload } from "../../shared/reply-payload.types.js";
import type { DeliveryContext } from "../../utils/delivery-context.types.js";
import { INTERNAL_MESSAGE_CHANNEL } from "../../utils/message-channel.js";
import type {
  SessionEventOptions,
  SessionEventTarget,
  SessionEventOutcome,
} from "./session-event-contract.js";
import { getSessionEventRuntimeConfig } from "./session-event-target.js";

type RouteReplyParams = Parameters<typeof import("./route-reply.js").routeReply>[0];
type SessionEventDeliveryParams = Pick<
  RouteReplyParams,
  | "cfg"
  | "agentId"
  | "sessionKey"
  | "payload"
  | "replyKind"
  | "abortSignal"
  | "beforeDeliver"
  | "assertCurrent"
>;

export async function prepareSessionEventDelivery(
  route: DeliveryContext,
  assertCurrent: () => void,
): Promise<
  (params: SessionEventDeliveryParams) => ReturnType<typeof import("./route-reply.js").routeReply>
> {
  const { isRoutableChannel, routeReply, routePreparedReply } = await import("./route-reply.js");
  assertCurrent();
  if (!isRoutableChannel(route.channel) || !route.to) {
    throw new Error(
      "Session event has no original external delivery route; inspect the session result or choose a delivery destination",
    );
  }
  const { channel, to, accountId, threadId } = route;
  return async (params) => {
    const { payload, ...delivery } = params;
    const destination = { channel, to, accountId, threadId, mirror: false };
    if (params.replyKind !== "final") {
      return routeReply({ ...params, ...destination });
    }
    // Dispatch already applied final lane policy and normalized this payload.
    // Preserve admitted reasoning without enabling raw tool or block reasoning.
    const { createStructuredOutboundPayloadPlan } =
      await import("../../infra/outbound/payloads.js");
    const [plan] = createStructuredOutboundPayloadPlan([payload]);
    if (!plan) {
      return { ok: true, delivered: false, suppressed: true };
    }
    return routePreparedReply({ ...delivery, ...destination, plan });
  };
}

/** Keep delivery evidence across batches, but read the route only after refreshing the current lease. */
export function createSessionEventDelivery({
  agentId,
  sessionKey,
  signal,
  options,
  prepareCurrent,
  assertCurrent,
  assertEffectCurrent,
  current,
}: {
  agentId: string;
  sessionKey: string;
  signal: AbortSignal;
  options: SessionEventOptions;
  prepareCurrent: () => Promise<void>;
  assertCurrent: () => void;
  assertEffectCurrent: () => void;
  current: () => {
    route: DeliveryContext | undefined;
    target: SessionEventTarget | undefined;
    sourceDeliveryOutcome: SessionEventOutcome["sourceDeliveryOutcome"];
  };
}) {
  const delivery: Pick<
    SessionEventOutcome,
    | "delivered"
    | "deliveryAttempted"
    | "deliveryAmbiguous"
    | "deliveryError"
    | "deliverySuppressionReason"
    | "summary"
  > = { delivered: false, deliveryAttempted: false, deliveryAmbiguous: false };
  const deliver = async (payload: ReplyPayload, kind: "tool" | "block" | "final") => {
    await prepareCurrent();
    const { route, target, sourceDeliveryOutcome } = current();
    if (kind === "final" && payload.text) {
      delivery.summary ??= truncateUtf16Safe(payload.text, 2000);
    }
    if (
      options.deliver === false ||
      target?.deliver === false ||
      (options.suppressErrorDelivery && payload.isError === true)
    ) {
      return;
    }
    if (kind === "final" && sourceDeliveryOutcome?.satisfiesSourceDelivery) {
      return;
    }
    if (!route?.channel || route.channel === INTERNAL_MESSAGE_CHANNEL) {
      // The normal transcript remains the result for internal/WebChat turns.
      // This is not evidence of a transport send.
      return;
    }
    const deliverReply = await prepareSessionEventDelivery(route, assertCurrent);
    delivery.deliveryAttempted = true;
    const assertDeliveryCurrent = () => {
      assertEffectCurrent();
      options.scheduledAutomation?.assertDeliveryCurrent?.();
    };
    const result = await deliverReply({
      cfg: getSessionEventRuntimeConfig(),
      agentId,
      sessionKey,
      payload,
      replyKind: kind,
      abortSignal: signal,
      beforeDeliver: async () => {
        await options.scheduledAutomation?.beforeDeliver?.();
        assertDeliveryCurrent();
      },
      assertCurrent: assertDeliveryCurrent,
    });
    delivery.delivered ||= result.delivered;
    delivery.deliveryAmbiguous ||= result.ambiguous === true;
    if (!result.ok) {
      if (!options.scheduledAutomation) {
        throw new Error(result.error ?? "Session event delivery failed");
      }
      // Cron records transport failure separately from completed agent work.
      delivery.deliveryError = result.error ?? "Session event delivery failed";
    }
  };
  return { delivery, deliver };
}
