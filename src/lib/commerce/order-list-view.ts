/**
 * Pure, import-free helpers for the Orders list (safe in client bundles).
 */

export type OrderRowDates = {
  /** The date shown on the row for the active sort. */
  primary: { label: string; value: string };
  /** The other date, when it differs and is known. */
  secondary: { label: string; value: string } | null;
};

/**
 * Sorting by "Received by SQRATCH" must DISPLAY the receipt time: a Monday order imported on Friday
 * reads Friday, with Monday still available as the order date. Without a receipt time (an older
 * server) the row falls back to the store date and says so.
 */
export function describeOrderRowDates(
  row: { orderDate: string; storeOrderDate?: string | null; receivedAt?: string | null },
  sort: string,
): OrderRowDates {
  const storeDate = row.storeOrderDate ?? null;
  if (sort === "received" && row.receivedAt) {
    return {
      primary: { label: "Received", value: row.receivedAt },
      secondary: storeDate && storeDate !== row.receivedAt ? { label: "Order date", value: storeDate } : null,
    };
  }
  return { primary: { label: "Order date", value: row.orderDate }, secondary: null };
}

const RETURN_ENUMS: Readonly<Record<string, ReadonlySet<string>>> = {
  financialStatus: new Set(["PENDING", "AUTHORIZED", "PARTIALLY_PAID", "PAID", "PARTIALLY_REFUNDED", "REFUNDED", "VOIDED"]),
  fulfillmentStatus: new Set(["UNFULFILLED", "PARTIALLY_FULFILLED", "FULFILLED", "RESTOCKED"]),
  attributed: new Set(["attributed", "unattributed", "unavailable"]),
  dateBasis: new Set(["ingested"]),
  sort: new Set(["received"]),
};
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The filters that travel from the list to an order's detail page and back. A closed allow-list with
 * validated values: order numbers (a search term) and cursors never travel, and a hand-edited value
 * is dropped rather than echoed. Returns a query string without a leading "?" ("" when nothing).
 */
export function sanitizeOrderListReturnQuery(search: string): string {
  const source = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const out = new URLSearchParams();

  const connectionId = source.get("connectionId");
  if (connectionId && SAFE_ID.test(connectionId)) out.set("connectionId", connectionId);

  for (const [key, allowed] of Object.entries(RETURN_ENUMS)) {
    const value = source.get(key);
    if (value && allowed.has(value)) out.set(key, value);
  }
  for (const key of ["dateFrom", "dateTo"]) {
    const value = source.get(key);
    if (value && !Number.isNaN(new Date(value).getTime())) out.set(key, new Date(value).toISOString());
  }
  return out.toString();
}

/** The secondary (non-store, non-date) Orders filters, as the explorer holds them. All optional. */
export type OrderSecondaryFilters = {
  orderNumber?: string;
  financialStatus?: string;
  fulfillmentStatus?: string;
  attributed?: string;
  sort?: string;
};

const SUMMARY_FINANCIAL_LABELS: Readonly<Record<string, string>> = {
  PENDING: "Pending",
  AUTHORIZED: "Authorized",
  PARTIALLY_PAID: "Partially paid",
  PAID: "Paid",
  PARTIALLY_REFUNDED: "Partially refunded",
  REFUNDED: "Refunded",
  VOIDED: "Voided",
};
const SUMMARY_FULFILLMENT_LABELS: Readonly<Record<string, string>> = {
  UNFULFILLED: "Unfulfilled",
  PARTIALLY_FULFILLED: "Partially fulfilled",
  FULFILLED: "Fulfilled",
  RESTOCKED: "Restocked",
};
const SUMMARY_ATTRIBUTION_LABELS: Readonly<Record<string, string>> = {
  attributed: "Attributed",
  unattributed: "Unattributed",
  unavailable: "Unavailable",
};
const SUMMARY_SORT_LABELS: Readonly<Record<string, string>> = { received: "Received by SQRATCH" };

/**
 * The secondary filters that are currently set, as short "Name: Value" parts (empty when none).
 * Used for the collapsed "More filters" summary so a collapsed panel never hides an active filter.
 */
export function listActiveSecondaryFilters(filters: OrderSecondaryFilters): string[] {
  const parts: string[] = [];
  const attributed = filters.attributed?.trim();
  if (attributed) parts.push(`Attribution: ${SUMMARY_ATTRIBUTION_LABELS[attributed] ?? attributed}`);
  const financial = filters.financialStatus?.trim();
  if (financial) parts.push(`Status: ${SUMMARY_FINANCIAL_LABELS[financial] ?? financial}`);
  const fulfillment = filters.fulfillmentStatus?.trim();
  if (fulfillment) parts.push(`Fulfillment: ${SUMMARY_FULFILLMENT_LABELS[fulfillment] ?? fulfillment}`);
  const orderNumber = filters.orderNumber?.trim();
  if (orderNumber) parts.push(`Order: ${orderNumber}`);
  const sort = filters.sort?.trim();
  if (sort) parts.push(`Sort: ${SUMMARY_SORT_LABELS[sort] ?? sort}`);
  return parts;
}

/** "More filters" when none is set, otherwise "More filters · Attribution: Unavailable, Status: Paid". */
export function summarizeActiveFilters(filters: OrderSecondaryFilters): string {
  const parts = listActiveSecondaryFilters(filters);
  return parts.length === 0 ? "More filters" : `More filters · ${parts.join(", ")}`;
}
