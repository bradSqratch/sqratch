/**
 * Whether a commerce provider's orders can be tied back to a SQRATCH click, defined ONCE for the
 * Orders list, order detail, Sync details and Brand Analytics.
 *
 * Deliberately has no imports (it is used by client components) and fails closed: a provider that
 * is not listed is "unavailable", never a missed sale. Shopify carries SQRATCH's opaque attribution
 * evidence through its cart; Commerce7 does not yet (its order normalizer deliberately sets
 * `attributionToken: null`). A test keeps this table in step with the CommerceProvider enum and
 * that normalizer.
 */
export const ORDER_ATTRIBUTION_SUPPORTED: Readonly<Record<string, boolean>> = {
  SHOPIFY: true,
  COMMERCE7: false,
};

/**
 * - attributed: the order matched a SQRATCH click.
 * - unattributed: attribution is supported for this provider and no click matched.
 * - unavailable: this provider cannot attribute orders yet, so "unattributed" would be misleading.
 */
export type OrderAttributionStatus = "attributed" | "unattributed" | "unavailable";

export const ORDER_ATTRIBUTION_LABELS: Readonly<Record<OrderAttributionStatus, string>> = {
  attributed: "Attributed",
  unattributed: "Unattributed",
  unavailable: "Unavailable",
};

export function providerSupportsOrderAttribution(provider: string): boolean {
  return ORDER_ATTRIBUTION_SUPPORTED[provider] === true;
}

export function classifyOrderAttribution(order: {
  provider: string;
  attributed: boolean;
}): OrderAttributionStatus {
  if (order.attributed) return "attributed";
  return providerSupportsOrderAttribution(order.provider) ? "unattributed" : "unavailable";
}

export function summarizeOrderAttribution(
  orders: ReadonlyArray<{ provider: string; attributed: boolean }>,
) {
  const summary = { total: orders.length, attributed: 0, unattributed: 0, unavailable: 0 };
  for (const order of orders) summary[classifyOrderAttribution(order)] += 1;
  return summary;
}

/** Provider ids by capability, for building database filters. */
export function attributionProviderIds(): { supported: string[]; unsupported: string[] } {
  const entries = Object.entries(ORDER_ATTRIBUTION_SUPPORTED);
  return {
    supported: entries.filter(([, ok]) => ok).map(([id]) => id),
    unsupported: entries.filter(([, ok]) => !ok).map(([id]) => id),
  };
}
