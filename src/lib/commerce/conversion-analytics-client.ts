/**
 * src/lib/commerce/conversion-analytics-client.ts
 *
 * PHASE 24 — pure, DB-free, network-free response types and runtime
 * validators for `GET /api/brand/analytics/conversions` and
 * `GET /api/creator/analytics/conversions`. Same idiom as
 * `src/app/(withSidebar)/dashboard/brand/commerce/commerce-response-validation.ts`
 * and `product-catalog-helpers.ts`: kept separate from the page components so
 * they are unit-testable with `node:test` and no DOM (this repo has no React
 * testing library), and so a malformed server response fails into a
 * controlled UI error rather than "Cannot read properties of undefined."
 *
 * Both routes serialize `{ data: T }` — `fetchJson`
 * (`@/components/experience/client-utils`) already unwraps that envelope, so
 * every parser here validates the ALREADY-UNWRAPPED value.
 *
 * MONEY IS ALWAYS AN ARRAY, GROUPED BY CURRENCY. `MoneyRow[]` mirrors
 * `MinorByCurrencyRow[]` from `order-analytics.ts` exactly (decimal-string
 * `minor`, never a parsed number, so a value beyond `Number.MAX_SAFE_INTEGER`
 * is never silently corrupted in transit). No helper in this file ever sums
 * two `MoneyRow`s together — see `formatMoneyRows` below, which renders each
 * currency independently and is the ONLY intended rendering path for one of
 * these arrays.
 */

import type { OrderDateBasis } from "@/lib/commerce/order-date-basis";
import { parseReportMeta, type ReportMeta } from "@/lib/report-meta";
import { formatMoneyDisplay, getCurrencyExponent } from "./money";

// ---------------------------------------------------------------------------
// Shared primitives
// ---------------------------------------------------------------------------

export type ConversionRange = { start: string; end: string };

export type MoneyRow = { currencyCode: string; minor: string };

export type ConversionCounts = {
  totalIngestedOrders: number;
  attributedOrders: number;
  currentlyNetPositivePaidOrders: number;
  pendingOrAuthorizedOrders: number;
  partiallyRefundedOrders: number;
  fullyRefundedOrders: number;
};

/** A dimension resolved (or not) to a display name — see `conversion-breakdown-naming.ts`. */
export type NamedBreakdownRow = { id: string; name: string | null; orders: number };

export type ProviderBreakdownRow = { id: string; orders: number };

/**
 * PHASE D — one UTC day of the conversion/revenue trend.
 *
 * Money stays PER CURRENCY here exactly as it does in the headline figures.
 * There is deliberately no combined total on a trend point: summing CAD and
 * USD yields a number denominated in nothing, and a chart is precisely where
 * that mistake would look most convincing.
 */
export type ConversionDailyPoint = {
  /** `YYYY-MM-DD`, UTC. */
  date: string;
  attributedOrders: number;
  currentlyNetPositivePaidOrders: number;
  /** Order value of every attributed order that day, whatever its payment status. Not money collected. */
  attributedOrderValueByCurrency: MoneyRow[];
  refundedAttributedValueByCurrency: MoneyRow[];
  /** Paid, partially paid and partially refunded orders only. Not a payment total. */
  currentNetAttributedOrderValueByCurrency: MoneyRow[];
};

/** A money field must be present and well-formed. */
function moneyField(record: Record<string, unknown>, name: string): MoneyRow[] | null {
  const value = record[name];
  return isMoneyRowArray(value) ? value : null;
}

function normalizeConversionDailyPoint(value: unknown): ConversionDailyPoint | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const point = value as Record<string, unknown>;
  // A strict `YYYY-MM-DD` bucket key — a malformed one would silently
  // mis-order the series.
  if (typeof point.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(point.date)) return null;
  if (typeof point.attributedOrders !== "number" || !Number.isFinite(point.attributedOrders)) return null;
  if (
    typeof point.currentlyNetPositivePaidOrders !== "number" ||
    !Number.isFinite(point.currentlyNetPositivePaidOrders)
  ) {
    return null;
  }
  const orderValue = moneyField(point, "attributedOrderValueByCurrency");
  const refunded = moneyField(point, "refundedAttributedValueByCurrency");
  const currentNet = moneyField(point, "currentNetAttributedOrderValueByCurrency");
  if (!orderValue || !refunded || !currentNet) return null;
  return {
    ...(point as unknown as ConversionDailyPoint),
    attributedOrderValueByCurrency: orderValue,
    refundedAttributedValueByCurrency: refunded,
    currentNetAttributedOrderValueByCurrency: currentNet,
  };
}

/**
 * Validates the optional daily trend.
 *
 * Returns `[]` when the field is ABSENT (an older server that does not send
 * it yet is not an error), but `null` when it is present-and-malformed —
 * those are different failures and must not be collapsed.
 */
export function parseConversionDailyTrend(value: unknown): ConversionDailyPoint[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const points = value.map(normalizeConversionDailyPoint);
  if (points.some((point) => point === null)) return null;
  return points as ConversionDailyPoint[];
}

/**
 * PURE. Every distinct currency appearing anywhere in a trend, in a stable
 * order (`UNKNOWN` last, matching the aggregator's own sort).
 *
 * Exists so the UI can render ONE table per currency instead of trying to
 * put several currencies in one column — which is the shape that invites an
 * accidental cross-currency total.
 */
export function currenciesInTrend(trend: readonly ConversionDailyPoint[]): string[] {
  const codes = new Set<string>();
  for (const point of trend) {
    for (const row of [
      ...point.attributedOrderValueByCurrency,
      ...point.refundedAttributedValueByCurrency,
      ...point.currentNetAttributedOrderValueByCurrency,
    ]) {
      codes.add(row.currencyCode);
    }
  }
  return [...codes].sort((a, b) => {
    if (a === "UNKNOWN") return 1;
    if (b === "UNKNOWN") return -1;
    return a.localeCompare(b);
  });
}

/** PURE. The minor amount for ONE currency on ONE day, or `null` when that currency had none. */
export function minorForCurrency(rows: readonly MoneyRow[], currencyCode: string): string | null {
  return rows.find((row) => row.currencyCode === currencyCode)?.minor ?? null;
}

const COUNT_FIELDS: readonly (keyof ConversionCounts)[] = [
  "totalIngestedOrders",
  "attributedOrders",
  "currentlyNetPositivePaidOrders",
  "pendingOrAuthorizedOrders",
  "partiallyRefundedOrders",
  "fullyRefundedOrders",
];

function isValidCounts(record: Record<string, unknown>): record is Record<string, unknown> & ConversionCounts {
  return COUNT_FIELDS.every((field) => typeof record[field] === "number" && Number.isFinite(record[field]));
}

function isMoneyRow(value: unknown): value is MoneyRow {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.currencyCode === "string" && typeof row.minor === "string";
}

function isMoneyRowArray(value: unknown): value is MoneyRow[] {
  return Array.isArray(value) && value.every(isMoneyRow);
}

function isNamedBreakdownRow(value: unknown): value is NamedBreakdownRow {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    (row.name === null || typeof row.name === "string") &&
    typeof row.orders === "number"
  );
}

function isNamedBreakdownArray(value: unknown): value is NamedBreakdownRow[] {
  return Array.isArray(value) && value.every(isNamedBreakdownRow);
}

function isProviderBreakdownRow(value: unknown): value is ProviderBreakdownRow {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string" && typeof row.orders === "number";
}

function isProviderBreakdownArray(value: unknown): value is ProviderBreakdownRow[] {
  return Array.isArray(value) && value.every(isProviderBreakdownRow);
}

function normalizeBasis(record: Record<string, unknown>): { dateBasis: OrderDateBasis; fallbackOrderCount: number; meta: ReportMeta | null } {
  const dateBasis: OrderDateBasis = record.dateBasis === "provider" ? "provider" : "ingested";
  const count = record.fallbackOrderCount;
  return {
    dateBasis,
    fallbackOrderCount: typeof count === "number" && count >= 0 ? count : 0,
    meta: parseReportMeta(record.meta),
  };
}

function isRange(value: unknown): value is ConversionRange {
  if (!value || typeof value !== "object") return false;
  const range = value as Record<string, unknown>;
  return typeof range.start === "string" && typeof range.end === "string";
}

export type FinancialStatusCountRow = { status: string; orders: number };

type NormalizedMoney = {
  attributedOrderValueByCurrency: MoneyRow[];
  refundedAttributedValueByCurrency: MoneyRow[];
  currentNetAttributedOrderValueByCurrency: MoneyRow[];
  financialStatusBreakdown: FinancialStatusCountRow[];
  cancelledAttributedOrders: number;
};

/** Validates every money field (under either name) and returns the normalized, current-named fields. */
function normalizeMoney(record: Record<string, unknown>): NormalizedMoney | null {
  const orderValue = moneyField(record, "attributedOrderValueByCurrency");
  const refunded = moneyField(record, "refundedAttributedValueByCurrency");
  const currentNet = moneyField(record, "currentNetAttributedOrderValueByCurrency");
  if (!orderValue || !refunded || !currentNet) return null;
  const breakdown = record.financialStatusBreakdown;
  if (
    breakdown !== undefined &&
    !(
      Array.isArray(breakdown) &&
      breakdown.every(
        (row) =>
          row && typeof row === "object" && typeof row.status === "string" && typeof row.orders === "number" && Number.isFinite(row.orders),
      )
    )
  ) {
    return null;
  }
  const cancelled = record.cancelledAttributedOrders;
  if (cancelled !== undefined && !(typeof cancelled === "number" && Number.isFinite(cancelled))) return null;
  return {
    attributedOrderValueByCurrency: orderValue,
    refundedAttributedValueByCurrency: refunded,
    currentNetAttributedOrderValueByCurrency: currentNet,
    financialStatusBreakdown: (breakdown as FinancialStatusCountRow[] | undefined) ?? [],
    cancelledAttributedOrders: (cancelled as number | undefined) ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Brand response — GET /api/brand/analytics/conversions
// ---------------------------------------------------------------------------

export type BrandConversionAnalytics = ConversionCounts & NormalizedMoney & {
  range: ConversionRange;
  /** Which date placed each order in the period; "ingested" when the server predates the basis option. */
  dateBasis: OrderDateBasis;
  /** Orders dated by SQRATCH's receipt time because the store gave no date (provider basis only). */
  fallbackOrderCount: number;
  /** What this report covers. `null` from a server that predates it, or when malformed. */
  meta?: ReportMeta | null;
  attributedOrdersByProvider: ProviderBreakdownRow[];
  /** Every order in the period by provider, attributed or not. `[]` from a server that predates it. */
  storeOrdersByProvider?: ProviderBreakdownRow[];
  /**
   * Already brand-owned-only by construction (the route drops a foreign
   * entry campaign before aggregation — see the route's `ownedCampaignId`).
   * There is deliberately no "other brand's campaign" bucket here: a foreign
   * entry campaign still counts toward `attributedOrders` above, it simply
   * has nothing to name in this breakdown.
   */
  attributedOrdersByEntryCampaign: NamedBreakdownRow[];
  attributedOrdersByProductCampaign: NamedBreakdownRow[];
  attributedOrdersByExperience: NamedBreakdownRow[];
  attributedOrdersByCreator: NamedBreakdownRow[];
  attributedOrdersByLesson: NamedBreakdownRow[];
  attributedOrdersByProduct: NamedBreakdownRow[];
  /** PHASE D — UTC daily trend over the same range. `[]` when the server sends none. */
  dailyTrend: ConversionDailyPoint[];
};

export function parseBrandConversionAnalytics(data: unknown): BrandConversionAnalytics | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (!isRange(record.range)) return null;
  if (!isValidCounts(record)) return null;
  const money = normalizeMoney(record);
  if (!money) return null;
  if (!isProviderBreakdownArray(record.attributedOrdersByProvider)) return null;
  const namedFields = [
    "attributedOrdersByEntryCampaign",
    "attributedOrdersByProductCampaign",
    "attributedOrdersByExperience",
    "attributedOrdersByCreator",
    "attributedOrdersByLesson",
    "attributedOrdersByProduct",
  ] as const;
  if (!namedFields.every((field) => isNamedBreakdownArray(record[field]))) return null;
  const dailyTrend = parseConversionDailyTrend(record.dailyTrend);
  if (dailyTrend === null) return null;
  // Lenient: an older server omits it, and a malformed value reads as "unknown", never a failure.
  const storeOrdersByProvider = isProviderBreakdownArray(record.storeOrdersByProvider)
    ? record.storeOrdersByProvider
    : [];
  return { ...(data as BrandConversionAnalytics), ...money, ...normalizeBasis(record), storeOrdersByProvider, dailyTrend };
}

/**
 * Which providers can tie an order back to a SQRATCH click today. Shopify carries the opaque
 * attribution evidence through its cart; Commerce7 does not yet (its order normalizer
 * deliberately sets `attributionToken: null`). A test keeps this in step with that normalizer.
 */
export const ORDER_ATTRIBUTION_SUPPORTED: Readonly<Record<string, boolean>> = {
  SHOPIFY: true,
  COMMERCE7: false,
};

const ATTRIBUTION_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  SHOPIFY: "Shopify",
  COMMERCE7: "Commerce7",
};

export type AttributedOrdersView = {
  /** The headline figure: a number, or text when a number would be a false zero. */
  value: string;
  /** One sentence of context, or null when the number speaks for itself. */
  note: string | null;
};

/**
 * True when every order in the period came from a provider whose orders cannot be attributed
 * (today: Commerce7). The attribution-based figures are then "not available", not zero.
 */
export function isAttributionUnavailable(input: {
  totalIngestedOrders: number;
  storeOrdersByProvider?: readonly ProviderBreakdownRow[];
}): boolean {
  if (input.totalIngestedOrders <= 0) return false;
  const unsupportedOrders = (input.storeOrdersByProvider ?? [])
    .filter((row) => row.orders > 0 && ORDER_ATTRIBUTION_SUPPORTED[row.id] === false)
    .reduce((sum, row) => sum + row.orders, 0);
  return unsupportedOrders >= input.totalIngestedOrders;
}

/**
 * What to show for "Attributed orders". A bare 0 is only honest when orders could have been
 * attributed; for a provider that cannot be, it says so instead.
 */
export function describeAttributedOrders(input: {
  attributedOrders: number;
  totalIngestedOrders: number;
  storeOrdersByProvider?: readonly ProviderBreakdownRow[];
}): AttributedOrdersView {
  const { attributedOrders, totalIngestedOrders } = input;
  if (totalIngestedOrders === 0) {
    return { value: "0", note: "No store orders in this period" };
  }
  const unsupported = (input.storeOrdersByProvider ?? []).filter(
    (row) => row.orders > 0 && ORDER_ATTRIBUTION_SUPPORTED[row.id] === false,
  );
  const unsupportedOrders = unsupported.reduce((sum, row) => sum + row.orders, 0);
  const names = unsupported.map((row) => ATTRIBUTION_PROVIDER_LABELS[row.id] ?? row.id).join(" and ");
  const orderWord = (count: number) => `${count} store order${count === 1 ? "" : "s"}`;

  if (unsupported.length > 0 && unsupportedOrders >= totalIngestedOrders) {
    return { value: "Not available", note: `Not available for ${names} yet · ${orderWord(totalIngestedOrders)}` };
  }
  if (unsupported.length > 0) {
    return {
      value: String(attributedOrders),
      note: `${names} orders can't be attributed yet · ${orderWord(totalIngestedOrders)} in total`,
    };
  }
  if (attributedOrders === 0) {
    return { value: "0", note: `No attributed orders · ${orderWord(totalIngestedOrders)}` };
  }
  return { value: String(attributedOrders), note: `of ${orderWord(totalIngestedOrders)}` };
}

// ---------------------------------------------------------------------------
// Creator response — GET /api/creator/analytics/conversions
//
// Deliberately NO entry/product campaign fields in this type: the route
// always nulls those dimensions out before aggregation (a creator's clicks
// can legitimately carry a sponsoring brand's campaign id, which belongs to
// the brand, not the creator), so `buildConversionAnalytics` always returns
// them empty here. A permissive parser that ignores extra fields is exactly
// right — the raw response may still carry the two empty arrays, and this
// type simply never names them, so the Creator page has no field to render
// them from and cannot accidentally present "0 campaign performance" (see
// that page's own doc comment for why an empty array is not the same claim
// as "deliberately withheld").
// ---------------------------------------------------------------------------

export type CreatorConversionAnalytics = ConversionCounts & NormalizedMoney & {
  range: ConversionRange;
  dateBasis: OrderDateBasis;
  fallbackOrderCount: number;
  meta?: ReportMeta | null;
  attributedOrdersByProvider: ProviderBreakdownRow[];
  attributedOrdersByExperience: NamedBreakdownRow[];
  attributedOrdersByLesson: NamedBreakdownRow[];
  attributedOrdersByProduct: NamedBreakdownRow[];
  /** PHASE D — UTC daily trend over the same range. `[]` when the server sends none. */
  dailyTrend: ConversionDailyPoint[];
  /** Echoes the validated, ownership-checked filter actually applied — never raw request input. */
  filters: { experienceId: string | null };
};

export function parseCreatorConversionAnalytics(data: unknown): CreatorConversionAnalytics | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (!isRange(record.range)) return null;
  if (!isValidCounts(record)) return null;
  const money = normalizeMoney(record);
  if (!money) return null;
  if (!isProviderBreakdownArray(record.attributedOrdersByProvider)) return null;
  const namedFields = [
    "attributedOrdersByExperience",
    "attributedOrdersByLesson",
    "attributedOrdersByProduct",
  ] as const;
  if (!namedFields.every((field) => isNamedBreakdownArray(record[field]))) return null;
  const filters = record.filters as Record<string, unknown> | undefined;
  if (!filters || (filters.experienceId !== null && typeof filters.experienceId !== "string")) return null;
  const dailyTrend = parseConversionDailyTrend(record.dailyTrend);
  if (dailyTrend === null) return null;
  return { ...(data as CreatorConversionAnalytics), ...money, ...normalizeBasis(record), dailyTrend };
}

// ---------------------------------------------------------------------------
// Display helpers
// ---------------------------------------------------------------------------

/** Best-effort label for a `CommerceProvider` value. An unrecognized/future value renders as-is rather than crashing. */
const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  SHOPIFY: "Shopify",
  COMMERCE7: "Commerce7",
};

export function providerLabel(provider: string): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

/**
 * The exponent used to render a `MoneyRow`. Every persisted order money
 * column is denominated in the connection's OWN currency at whatever
 * exponent that currency actually uses (see `money.ts`'s
 * `getCurrencyExponent`) — this reuses that resolution exactly rather than
 * hardcoding `/100` (see `formatMoneyDisplay`'s own header for why that would
 * silently misrender JPY/KWD-style currencies).
 *
 * `UNKNOWN` (the aggregator's bucket for a row whose own currency could not
 * be resolved — see `order-analytics.ts`) is handled by the caller BEFORE
 * this is invoked: an amount with no known currency must never be formatted
 * as if it had one. See `formatMoneyRows` below.
 */
export function moneyRowExponent(currencyCode: string): number {
  return getCurrencyExponent(currencyCode).exponent;
}

const UNKNOWN_CURRENCY_CODE = "UNKNOWN";

/**
 * Renders one `MoneyRow[]` as an array of independently-labelled display
 * lines — NEVER a single summed figure (see this file's header). The
 * `UNKNOWN` bucket (a row whose own currency could not be resolved) is
 * rendered as an explicit, intentionally unformatted minor-unit count rather
 * than fabricating a `$`/exponent for a currency we do not actually know —
 * see PART 5 of the Phase 24 task brief.
 */
export function formatMoneyRows(rows: readonly MoneyRow[]): string[] {
  return rows.map((row) => {
    if (row.currencyCode === UNKNOWN_CURRENCY_CODE) {
      return `Unknown currency — ${row.minor} minor units`;
    }
    return formatMoneyDisplay(row.minor, row.currencyCode, moneyRowExponent(row.currencyCode));
  });
}
