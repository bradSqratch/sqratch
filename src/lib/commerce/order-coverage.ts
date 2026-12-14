/**
 * One plain sentence per connection that tells a Brand how far its order list can
 * be trusted: when SQRATCH last received an order and last processed a webhook,
 * and whether anything stops new orders arriving.
 *
 * Pure and client-safe. It deliberately says "received", never "complete through",
 * because SQRATCH does not store a coverage watermark.
 */
import {
  formatShortDate,
  PROVIDER_LABELS,
  type StatusConnectionState,
  type StatusProvider,
} from "./connection-status-view";

export type OrderCoverageInput = {
  provider: StatusProvider;
  status: StatusConnectionState;
  latestOrderIngestedAt: string | null;
  latestWebhookProcessedAt: string | null;
  /** Commerce7 only. `false` means the receiver is not set up, so orders are not arriving by themselves. */
  orderReceiverConfigured?: boolean;
  /** False when part of the connection data could not be loaded. */
  complete?: boolean;
  now?: Date;
};

export type OrderCoverageView = {
  tone: "ok" | "warning";
  text: string;
};

export function describeOrderCoverage(input: OrderCoverageInput): OrderCoverageView {
  const name = PROVIDER_LABELS[input.provider];
  const now = input.now ?? new Date();

  if (input.status === "REQUIRES_RECONNECT" || input.status === "ERROR") {
    return { tone: "warning", text: `${name}: new orders aren't arriving until you reconnect.` };
  }
  if (input.status === "DISCONNECTED" || input.status === "UNINSTALLED") {
    return { tone: "warning", text: `${name} is disconnected, so no new orders arrive. Past orders are kept.` };
  }
  if (input.status === "PENDING") {
    return { tone: "warning", text: `${name} setup hasn't finished, so no orders arrive yet.` };
  }
  if (input.provider === "COMMERCE7" && input.orderReceiverConfigured === false) {
    return { tone: "warning", text: "Commerce7: the order receiver isn't set up, so new orders won't arrive on their own." };
  }

  const order = input.latestOrderIngestedAt ? formatShortDate(input.latestOrderIngestedAt, now) : null;
  const webhook = input.latestWebhookProcessedAt ? formatShortDate(input.latestWebhookProcessedAt, now) : null;
  const parts = [
    order ? `Last order received ${order}` : "No orders received yet",
    ...(webhook ? [`last webhook ${webhook}`] : []),
  ];
  const text = `${name}: ${parts.join(" · ")}`;
  if (input.complete === false) {
    return { tone: "warning", text: `${text} · some data couldn't load` };
  }
  return { tone: "ok", text };
}
