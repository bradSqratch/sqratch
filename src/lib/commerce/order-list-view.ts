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
