"use client";

import { DateBasisNotes, DateBasisSelect } from "@/components/commerce/date-basis-select";
import { parseOrderDateBasis, type OrderDateBasis } from "@/lib/commerce/order-date-basis";
import { useEffect, useMemo, useRef, useState } from "react";
import { useUrlFilters } from "@/hooks/use-url-filters";
import { FunnelStageCounts } from "@/components/analytics/funnel-stage-counts";
import Link from "next/link";
import { BrandPageShell } from "@/components/brand/page-shell";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";
import {
  currenciesInTrend,
  formatMoneyRows,
  minorForCurrency,
  parseBrandConversionAnalytics,
  providerLabel,
  type BrandConversionAnalytics,
  type ConversionDailyPoint,
  type MoneyRow,
  type NamedBreakdownRow,
  type ProviderBreakdownRow,
} from "@/lib/commerce/conversion-analytics-client";
import {
  CONVERSION_SECTION_TITLE,
  ORDER_VALUE_LABELS,
  TREND_COLUMN_LABELS,
} from "@/lib/commerce/analytics-labels";
import { FinancialStatusBreakdown } from "@/components/commerce/financial-status-breakdown";
import { AttributionNote, ReportScopeCaption } from "@/components/commerce/report-scope-caption";
import {
  ENTRY_CAMPAIGN_BREAKDOWN_TITLE,
  PRODUCT_BREAKDOWN_NOTE,
  PRODUCT_BREAKDOWN_TITLE,
  PRODUCT_CAMPAIGN_BREAKDOWN_TITLE,
} from "@/lib/commerce/analytics-labels";
import { buildOrderExplorerHref } from "@/lib/commerce/order-drilldown";
import { parseReportMeta } from "@/lib/report-meta";

import { defaultBrandAnalyticsDates, brandAnalyticsDateError } from "@/lib/commerce/brand-analytics-filters";

type BoundedCount = { value: number; truncated: boolean };

/**
 * Mirrors `BrandCommerceAnalyticsData` in
 * `src/app/api/brand/analytics/commerce/route.ts`.
 *
 * The two campaign breakdowns are kept structurally apart here for the same
 * reason they are on the server: `entryCampaignBreakdown` answers HOW visitors
 * arrived, `productCampaignBreakdown` answers WHICH campaign authorized the
 * product they clicked, one click can be in both, and adding them double-counts.
 * They are therefore rendered as two separately-labelled tables and are never
 * summed into a single "Campaign" figure.
 *
 * A non-"OWN" entry row carries a null id and name by construction: the server
 * collapses every other tenant's campaign into one generic bucket, so this
 * client has nothing to redact and no way to reveal a competitor's campaign.
 */
type CommerceEntryCampaignRow =
  | {
      kind: "ENTRY_CAMPAIGN";
      disclosure: "OWN";
      campaignId: string;
      campaignName: string | null;
      clicks: number;
    }
  | {
      kind: "ENTRY_CAMPAIGN";
      disclosure: "OTHER_CAMPAIGN" | "NONE";
      campaignId: null;
      campaignName: null;
      clicks: number;
    };

type CommerceProductCampaignRow =
  | {
      kind: "PRODUCT_CAMPAIGN";
      disclosure: "OWN";
      campaignId: string;
      campaignName: string;
      clicks: number;
    }
  | {
      kind: "PRODUCT_CAMPAIGN";
      disclosure: "OTHER_CAMPAIGN";
      campaignId: null;
      campaignName: null;
      clicks: number;
    };

type CommerceRankedEntity = { id: string; name: string | null; clicks: number };

type CommerceAnalyticsResponse = {
  /** Validated with `parseReportMeta` before use. */
  meta?: unknown;
  range: { start: string; end: string };
  limit: number;
  totals: {
    clicks: number;
    uniqueSessions: BoundedCount;
    uniqueUsers: BoundedCount;
    campaignEntryClicks: number;
    directEntryClicks: number;
  };
  timeSeries: Array<{ date: string; clicks: number }>;
  timeSeriesTruncated: boolean;
  surfaceBreakdown: Record<
    "BRAND_STOREFRONT" | "CAMPAIGN_PRODUCT" | "LESSON" | "UNKNOWN",
    number
  >;
  providerBreakdown: Array<{ provider: string; clicks: number }>;
  entryCampaignBreakdown: CommerceEntryCampaignRow[];
  productCampaignBreakdown: CommerceProductCampaignRow[];
  topProducts: CommerceRankedEntity[];
  topExperiences: CommerceRankedEntity[];
  topLessons: CommerceRankedEntity[];
};

const SURFACE_LABELS: Record<
  "BRAND_STOREFRONT" | "CAMPAIGN_PRODUCT" | "LESSON" | "UNKNOWN",
  string
> = {
  BRAND_STOREFRONT: "Brand storefront",
  CAMPAIGN_PRODUCT: "Campaign product",
  LESSON: "Lesson",
  UNKNOWN: "Not recorded",
};

type AnalyticsResponse = {
  /** Validated with `parseReportMeta` before use. */
  meta?: unknown;
  campaigns: Array<{
    id: string;
    name: string;
    slug: string;
  }>;
  totals: {
    scans: number;
    unlocks: number;
    lessonStarts: number;
    lessonCompletions: number;
    shopClicks: number;
  };
  byCampaign: Array<{
    id: string;
    name: string;
    slug: string;
    scans: number;
    unlocks: number;
    lessonStarts: number;
    lessonCompletions: number;
    shopClicks: number;
  }>;
};

export default function BrandAnalyticsPage() {
  // Filters live in the URL (dates, own campaign id, order-date basis only), so a
  // refresh or shared link keeps the same view. Defaults are omitted from the URL.
  const [defaults] = useState(() => ({ campaignId: "", ...defaultBrandAnalyticsDates(new Date()), dateBasis: "provider" as string }));
  const [urlFilters, setUrlFilters] = useUrlFilters(defaults);
  const { campaignId, dateFrom, dateTo } = urlFilters;
  const filters = useMemo(() => ({ campaignId, dateFrom, dateTo }), [campaignId, dateFrom, dateTo]);
  const setFilters = (update: (current: typeof filters) => typeof filters) => setUrlFilters(update(filters));
  const dateError = brandAnalyticsDateError(filters.dateFrom, filters.dateTo);
  const [campaigns, setCampaigns] = useState<AnalyticsResponse["campaigns"]>([]);
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [commerce, setCommerce] = useState<CommerceAnalyticsResponse | null>(null);
  const [commerceError, setCommerceError] = useState<string | null>(null);

  // PHASE 24 — the conversion/revenue panel is its OWN loading/error/data
  // state, isolated from engagement and click analytics above: a failure
  // here must never blank scans/unlocks/lesson data or click analytics, and
  // vice versa (see PART 19 of the task brief).
  const [conversion, setConversion] = useState<BrandConversionAnalytics | null>(null);
  const dateBasis: OrderDateBasis = parseOrderDateBasis(urlFilters.dateBasis) ?? "provider";
  const setDateBasis = (basis: OrderDateBasis) => setUrlFilters({ dateBasis: basis });
  const [conversionError, setConversionError] = useState<string | null>(null);
  const [conversionLoading, setConversionLoading] = useState(true);
  // Guards against a slow, superseded request landing after a newer one when
  // the date filters change quickly — same pattern as
  // `BrandProductsClient.tsx`'s `requestSeq`.
  const conversionRequestSeq = useRef(0);

  useEffect(() => {
    let active = true;
    setData(null);
    setError(null);
    if (dateError) return;
    async function load() {

      try {
        const query = new URLSearchParams();
        if (filters.campaignId) query.set("campaignId", filters.campaignId);
        if (filters.dateFrom) query.set("dateFrom", filters.dateFrom);
        if (filters.dateTo) query.set("dateTo", filters.dateTo);

        const result = await fetchJson<AnalyticsResponse>(
          `/api/brand/analytics?${query.toString()}`,
        );
        if (!active) return;
        setData(result);
        if (!filters.campaignId) setCampaigns(result.campaigns);
      } catch (loadError) {
        if (!active) return;
        setError(getErrorMessage(loadError, "Failed to load brand analytics."));
      }
    }

    void load();
    return () => { active = false; };
  }, [filters, dateError]);

  /**
   * Product-click analytics load on their own effect rather than being folded
   * into the one above.
   *
   * They are a SEPARATE ENDPOINT because they answer a different question on a
   * different key: `/api/brand/analytics` reports engagement per campaign the
   * brand owns, while `/api/brand/analytics/commerce` reports every click
   * attributed to the brand however the visitor arrived. Only the date bounds
   * are shared; the campaign filter above deliberately does NOT apply, which the
   * section says out loud rather than leaving a stale-looking panel.
   */
  useEffect(() => {
    let active = true;
    setCommerce(null);
    setCommerceError(null);
    if (dateError) return;
    async function loadCommerce() {

      try {
        const query = new URLSearchParams();
        if (filters.dateFrom) query.set("dateFrom", filters.dateFrom);
        if (filters.dateTo) query.set("dateTo", filters.dateTo);

        const result = await fetchJson<CommerceAnalyticsResponse>(
          `/api/brand/analytics/commerce?${query.toString()}`,
        );
        if (!active) return;
        setCommerce(result);
      } catch (loadError) {
        if (!active) return;
        setCommerce(null);
        setCommerceError(
          getErrorMessage(loadError, "Failed to load product click analytics."),
        );
      }
    }

    void loadCommerce();
    return () => { active = false; };
  }, [filters.dateFrom, filters.dateTo, dateError]);

  /**
   * Attributed conversions & revenue — a THIRD, independent endpoint and
   * effect. Like product clicks above, this is whole-brand and keyed only on
   * the date range: the campaign dropdown does not apply (see PART 7 of the
   * task brief and the section's own copy below), so it is deliberately
   * absent from this effect's dependency array.
   */
  useEffect(() => {
    const seq = ++conversionRequestSeq.current;
    let active = true;
    setConversion(null);
    setConversionError(null);
    if (dateError) {
      setConversionLoading(false);
      return;
    }

    async function loadConversion() {
      setConversionLoading(true);
      setConversionError(null);

      try {
        const query = new URLSearchParams();
        if (filters.dateFrom) query.set("dateFrom", filters.dateFrom);
        if (filters.dateTo) query.set("dateTo", filters.dateTo);
        query.set("dateBasis", dateBasis);

        const result = await fetchJson<unknown>(
          `/api/brand/analytics/conversions?${query.toString()}`,
        );
        if (!active || seq !== conversionRequestSeq.current) return;

        const parsed = parseBrandConversionAnalytics(result);
        if (!parsed) {
          setConversion(null);
          setConversionError("Conversion analytics came back in an unexpected format.");
          return;
        }
        setConversion(parsed);
      } catch (loadError) {
        if (!active || seq !== conversionRequestSeq.current) return;
        setConversion(null);
        setConversionError(
          getErrorMessage(loadError, "Failed to load conversion and order value analytics."),
        );
      } finally {
        if (active && seq === conversionRequestSeq.current) setConversionLoading(false);
      }
    }

    void loadConversion();
    return () => { active = false; };
  }, [filters.dateFrom, filters.dateTo, dateError, dateBasis]);

  return (
    <BrandPageShell
      title="Brand Analytics"
      description="Track scans, unlocks, lesson engagement, and shop clicks across brand-owned campaigns."
    >
      <PageCard>
        <h2 className="text-lg font-semibold">Global date range</h2>
        <p className="mt-1 text-sm text-copy-65">UTC calendar days. Applies to every section below.</p>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <label htmlFor="analytics-from" className="grid gap-2 text-sm">
            From
            <input id="analytics-from" type="date" value={filters.dateFrom}
              onChange={(event) => setFilters((current) => ({ ...current, dateFrom: event.target.value }))}
              className="flex h-10 rounded-md border border-edge/10 bg-inset/20 px-3 text-sm text-ink" />
          </label>
          <label htmlFor="analytics-to" className="grid gap-2 text-sm">
            To
            <input id="analytics-to" type="date" value={filters.dateTo}
              onChange={(event) => setFilters((current) => ({ ...current, dateTo: event.target.value }))}
              className="flex h-10 rounded-md border border-edge/10 bg-inset/20 px-3 text-sm text-ink" />
          </label>
        </div>
        {dateError && <p role="alert" className="mt-3 text-sm text-amber-700 dark:text-amber-300">{dateError}</p>}
      </PageCard>

      {!dateError && <>
      <PageCard>
        <h2 className="text-xl font-semibold">Engagement</h2>
        <p id="campaign-filter-scope" className="mt-1 text-sm text-copy-65">
          Campaign filters engagement only. Product clicks and conversions cover the whole brand.
        </p>
        <ReportScopeCaption meta={parseReportMeta(data?.meta)} />
        <label htmlFor="analytics-campaign" className="mt-3 grid max-w-md gap-2 text-sm">
          Campaign
          <select id="analytics-campaign" aria-describedby="campaign-filter-scope"
            value={filters.campaignId}
            onChange={(event) => setFilters((current) => ({ ...current, campaignId: event.target.value }))}
            className="flex h-10 rounded-md border border-edge/10 bg-inset/20 px-3 text-sm text-ink">
            <option value="">All campaigns</option>
            {campaigns.map((campaign) => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}
          </select>
        </label>
      </PageCard>

      {error && (
        <PageCard>
          <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
        </PageCard>
      )}

      {!data && !error ? (
        <PageCard>
          <p className="text-sm text-copy-65">Loading analytics...</p>
        </PageCard>
      ) : data ? (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
            <MetricCard label="Scans" value={data.totals.scans} />
            <MetricCard label="Unlocks" value={data.totals.unlocks} />
            <MetricCard label="Lesson starts" value={data.totals.lessonStarts} />
            <MetricCard
              label="Lesson completions"
              value={data.totals.lessonCompletions}
            />
            <MetricCard label="Shop clicks" value={data.totals.shopClicks} />
          </div>

          {Object.values(data.totals).every((value) => value === 0) ? (
            <p className="text-sm text-copy-65">No engagement was recorded in this date range.</p>
          ) : <PageCard>
            <h2 className="text-xl font-semibold">By campaign</h2>
            <div className="mt-5 overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead className="text-copy-55">
                  <tr>
                    <th className="pb-3">Campaign</th>
                    <th className="pb-3">Scans</th>
                    <th className="pb-3">Unlocks</th>
                    <th className="pb-3">Starts</th>
                    <th className="pb-3">Completions</th>
                    <th className="pb-3">Shop clicks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-edge/10">
                  {data.byCampaign.map((row) => (
                    <tr key={row.id}>
                      <td className="py-3">
                        <div>
                          <p className="font-medium">{row.name}</p>
                          <p className="text-xs text-copy-45">/{row.slug}</p>
                        </div>
                      </td>
                      <td className="py-3">{row.scans}</td>
                      <td className="py-3">{row.unlocks}</td>
                      <td className="py-3">{row.lessonStarts}</td>
                      <td className="py-3">{row.lessonCompletions}</td>
                      <td className="py-3">{row.shopClicks}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </PageCard>}
        </>
      ) : null}

      <FunnelStageCounts
        endpoint="/api/brand/analytics/funnel"
        filters={{ dateFrom: filters.dateFrom, dateTo: filters.dateTo, dateBasis, campaignId: filters.campaignId }}
      />

      <CommerceClickSection data={commerce} error={commerceError} campaignFilterId={filters.campaignId} />

      <ConversionAnalyticsSection
        data={conversion}
        error={conversionError}
        loading={conversionLoading}
        dateBasis={dateBasis}
        onDateBasisChange={setDateBasis}
        campaignFilterId={filters.campaignId}
      />
      </>}
    </BrandPageShell>
  );
}

/**
 * Outbound product clicks for the whole brand.
 *
 * Every figure here is a CLICK COUNT. SQRATCH records that a visitor was sent to
 * a merchant page and nothing after that, so this section never presents a
 * post-click outcome, and never fabricates a zero for one.
 */
function CommerceClickSection({
  data,
  error,
  campaignFilterId,
}: {
  data: CommerceAnalyticsResponse | null;
  error: string | null;
  campaignFilterId: string;
}) {
  if (error) {
    return (
      <PageCard>
        <h2 className="text-xl font-semibold">Product clicks</h2>
        <p className="mt-3 text-sm text-red-700 dark:text-red-300">{error}</p>
      </PageCard>
    );
  }

  if (!data) {
    return (
      <PageCard>
        <h2 className="text-xl font-semibold">Product clicks</h2>
        <p className="mt-3 text-sm text-copy-65">Loading product clicks...</p>
      </PageCard>
    );
  }

  const surfaceKeys = ["BRAND_STOREFRONT", "CAMPAIGN_PRODUCT", "LESSON", "UNKNOWN"] as const;
  const peakDailyClicks = data.timeSeries.reduce(
    (peak, point) => Math.max(peak, point.clicks),
    0,
  );
  const isEmpty = data.totals.clicks === 0;

  return (
    <>
      <PageCard>
        <h2 className="text-xl font-semibold">Product clicks</h2>
        <p className="mt-2 text-sm text-copy-65">
          Outbound clicks on your products across every experience.
        </p>
        <ReportScopeCaption meta={parseReportMeta(data.meta)} campaignFilterId={campaignFilterId} />
        <p className="mt-2 text-xs text-copy-45">
          Product clicks record outbound traffic separately from attributed
          conversions. Orders and order value are counted only when SQRATCH has
          exact attribution evidence from the commerce integration — see
          &quot;{CONVERSION_SECTION_TITLE}&quot; below.
        </p>
      </PageCard>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        <MetricCard label="Product clicks" value={data.totals.clicks} />
        <MetricCard
          label="Clicking sessions"
          value={formatBounded(data.totals.uniqueSessions)}
          hint={data.totals.uniqueSessions.truncated ? "Lower bound" : undefined}
        />
        <MetricCard
          label="Signed-in clickers"
          value={formatBounded(data.totals.uniqueUsers)}
          hint={data.totals.uniqueUsers.truncated ? "Lower bound" : undefined}
        />
        <MetricCard
          label="Campaign-entry clicks"
          value={data.totals.campaignEntryClicks}
        />
        <MetricCard label="Direct-entry clicks" value={data.totals.directEntryClicks} />
      </div>

      {isEmpty ? (
        <PageCard>
          <p className="text-sm text-copy-65">
            No product clicks were recorded in this date range.
          </p>
        </PageCard>
      ) : (
        <>
          <PageCard>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-lg font-semibold">Clicks per day</h3>
              {/* The sample is taken OLDEST-FIRST, so a truncated series is
                  complete for the early days of the range and then stops. The
                  later days genuinely read as 0 here even though the headline
                  total counts them, which is exactly what has to be said out
                  loud — "lower bound" alone would let a reader conclude traffic
                  stopped. */}
              {data.timeSeriesTruncated && (
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  Incomplete: this range exceeded the sampling limit, so only its
                  earliest clicks are charted. Later days can show 0 here while
                  still being counted in the total above.
                </p>
              )}
            </div>
            <div className="mt-5 max-h-80 overflow-y-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-copy-55">
                  <tr>
                    <th className="pb-3">Day (UTC)</th>
                    <th className="pb-3 w-full">Clicks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-edge/10">
                  {data.timeSeries.map((point) => (
                    <tr key={point.date}>
                      <td className="py-2 whitespace-nowrap pr-4">{point.date}</td>
                      <td className="py-2">
                        <div className="flex items-center gap-3">
                          <div
                            className="h-2 rounded-full bg-glass-45"
                            style={{
                              width:
                                peakDailyClicks > 0
                                  ? `${Math.round((point.clicks / peakDailyClicks) * 100)}%`
                                  : "0%",
                            }}
                          />
                          <span className="tabular-nums text-copy-75">
                            {point.clicks}
                          </span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </PageCard>

          <div className="grid gap-4 lg:grid-cols-2">
            <PageCard>
              <h3 className="text-lg font-semibold">Where the click happened</h3>
              <BreakdownTable
                columnLabel="Surface"
                rows={surfaceKeys.map((key) => ({
                  key,
                  label: SURFACE_LABELS[key],
                  clicks: data.surfaceBreakdown[key],
                }))}
                emptyLabel="No surface data."
              />
              <p className="mt-3 text-xs text-copy-45">
                &quot;Not recorded&quot; covers clicks logged before the surface was
                tracked. It is reported as unknown rather than guessed from
                whichever link survived.
              </p>
            </PageCard>

            <PageCard>
              <h3 className="text-lg font-semibold">Commerce platform</h3>
              <BreakdownTable
                columnLabel="Platform"
                rows={data.providerBreakdown.map((row) => ({
                  key: row.provider,
                  label: row.provider === "UNKNOWN" ? "Not recorded" : row.provider,
                  clicks: row.clicks,
                }))}
                emptyLabel="No platform data."
              />
            </PageCard>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <PageCard>
              <h3 className="text-lg font-semibold">Entry campaign</h3>
              <p className="mt-1 text-xs text-copy-45">
                How visitors reached the experience before clicking. Campaigns run
                by other brands are grouped together and never named.
              </p>
              <BreakdownTable
                columnLabel="Acquisition source"
                rows={data.entryCampaignBreakdown.map((row, index) => ({
                  key: row.campaignId ?? `${row.disclosure}-${index}`,
                  label:
                    row.disclosure === "OWN"
                      ? row.campaignName || row.campaignId
                      : row.disclosure === "OTHER_CAMPAIGN"
                        ? "Other brands' campaigns"
                        : "Campaign with no brand owner",
                  clicks: row.clicks,
                }))}
                emptyLabel="No campaign-entry clicks in this range."
              />
            </PageCard>

            <PageCard>
              <h3 className="text-lg font-semibold">Product campaign</h3>
              <p className="mt-1 text-xs text-copy-45">
                Which of your campaigns authorized the clicked product. Separate
                from entry campaigns above: one click can appear in both, so the
                two are never added together.
              </p>
              <BreakdownTable
                columnLabel="Authorizing campaign"
                rows={data.productCampaignBreakdown.map((row, index) => ({
                  key: row.campaignId ?? `drifted-${index}`,
                  label:
                    row.disclosure === "OWN"
                      ? row.campaignName
                      : "Campaign no longer owned by you",
                  clicks: row.clicks,
                }))}
                emptyLabel="No product-campaign clicks in this range."
              />
            </PageCard>
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            <PageCard>
              <h3 className="text-lg font-semibold">Top products</h3>
              <BreakdownTable
                columnLabel="Product"
                rows={data.topProducts.map((row) => ({
                  key: row.id,
                  label: row.name || "Untitled product",
                  clicks: row.clicks,
                }))}
                emptyLabel="No product clicks in this range."
              />
            </PageCard>

            <PageCard>
              <h3 className="text-lg font-semibold">Top experiences</h3>
              <BreakdownTable
                columnLabel="Experience"
                rows={data.topExperiences.map((row) => ({
                  key: row.id,
                  label: row.name || "Untitled experience",
                  clicks: row.clicks,
                }))}
                emptyLabel="No experience clicks in this range."
              />
            </PageCard>

            <PageCard>
              <h3 className="text-lg font-semibold">Top lessons</h3>
              <BreakdownTable
                columnLabel="Lesson"
                rows={data.topLessons.map((row) => ({
                  key: row.id,
                  label: row.name || "Untitled lesson",
                  clicks: row.clicks,
                }))}
                emptyLabel="No lesson clicks in this range."
              />
            </PageCard>
          </div>
        </>
      )}
    </>
  );
}

/**
 * Attributed conversions & revenue — PHASE 24.
 *
 * A separate measurement from product clicks above: a click is evidence a
 * visitor was sent to a merchant page, while everything below requires a
 * persisted `CommerceOrder` with EXACT SQRATCH attribution (the established
 * token mechanism — see `order-analytics.ts`). This section deliberately
 * never divides one by the other: click analytics are scoped by CLICK time
 * and conversion analytics are scoped by ORDER time, so an order can land in
 * a different date window than the click that produced it. A naive
 * "attributed orders / clicks" percentage would therefore be analytically
 * invalid, not merely imprecise, so no conversion-rate figure is computed or
 * shown anywhere in this file.
 *
 * Whole-brand and date-scoped only, exactly like the click section above:
 * the campaign dropdown does not apply here (this endpoint has no campaign
 * filter parameter), which the section says explicitly rather than leaving a
 * filter control that silently does nothing.
 */
const CONVERSION_COUNT_CARDS: Array<{
  key:
    | "totalIngestedOrders"
    | "attributedOrders"
    | "currentlyNetPositivePaidOrders"
    | "pendingOrAuthorizedOrders"
    | "partiallyRefundedOrders"
    | "fullyRefundedOrders";
  label: string;
  subtext: string;
}> = [
  {
    key: "totalIngestedOrders",
    label: "Orders in period",
    subtext:
      "Orders for this brand placed in the selected period (by the order date chosen above), whether attributed or not.",
  },
  {
    key: "attributedOrders",
    label: "Attributed orders",
    subtext: "Orders matched to an exact SQRATCH commerce click.",
  },
  {
    key: "currentlyNetPositivePaidOrders",
    label: "Current paid conversions",
    subtext:
      "Attributed orders that currently retain a positive net order value. Evidence of attribution, not a claim that SQRATCH caused the sale.",
  },
  {
    key: "pendingOrAuthorizedOrders",
    label: "Pending / authorized",
    subtext: "Attributed orders whose payment has not yet settled.",
  },
  {
    key: "partiallyRefundedOrders",
    label: "Partially refunded",
    subtext: "Attributed orders with a partial refund on record.",
  },
  {
    key: "fullyRefundedOrders",
    label: "Fully refunded",
    subtext:
      "Attributed orders refunded in full — never counted as a current paid conversion above.",
  },
];

function ConversionAnalyticsSection({
  data,
  error,
  loading,
  dateBasis,
  onDateBasisChange,
  campaignFilterId,
}: {
  data: BrandConversionAnalytics | null;
  error: string | null;
  loading: boolean;
  dateBasis: OrderDateBasis;
  onDateBasisChange: (next: OrderDateBasis) => void;
  campaignFilterId: string;
}) {
  if (error) {
    return (
      <PageCard>
        <h2 className="text-xl font-semibold">{CONVERSION_SECTION_TITLE}</h2>
        <DateBasisSelect value={dateBasis} onChange={onDateBasisChange} />
        <p className="mt-3 text-sm text-red-700 dark:text-red-300">{error}</p>
      </PageCard>
    );
  }

  if (loading || !data) {
    return (
      <PageCard>
        <h2 className="text-xl font-semibold">{CONVERSION_SECTION_TITLE}</h2>
        <DateBasisSelect value={dateBasis} onChange={onDateBasisChange} />
        <p className="mt-3 text-sm text-copy-65">Loading conversion analytics...</p>
      </PageCard>
    );
  }

  const noOrders = data.totalIngestedOrders === 0;
  const noAttributionYet = !noOrders && data.attributedOrders === 0;

  return (
    <>
      <PageCard>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold">{CONVERSION_SECTION_TITLE}</h2>
            <p className="mt-2 text-sm text-copy-65">
              Orders and order value, counted as attributed only when SQRATCH has exact
              attribution evidence from the commerce integration.
            </p>
            <ReportScopeCaption meta={data.meta} campaignFilterId={campaignFilterId} />
            <AttributionNote />
            <DateBasisSelect value={dateBasis} onChange={onDateBasisChange} />
            <DateBasisNotes basis={data.dateBasis} fallbackOrderCount={data.fallbackOrderCount} />
          </div>
          <div className="flex flex-wrap gap-2">
            {/* PHASE D7 — deep-links into the Order Explorer already filtered
                to attributed orders. Analytics stays READ-ONLY: there are
                deliberately no Catch Up / Reconcile / webhook controls here. */}
            <Button
              asChild
              variant="outline"
              className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
            >
              {/* Same period, date basis and `attributed` filter the figures
                  above used (see `buildOrderExplorerHref`). `attributed` is the
                  SAME parameter name the orders API and the explorer's own
                  toolbar use. A different name here would render the link inert. */}
              <Link href={buildOrderExplorerHref({ range: data.range, dateBasis: data.dateBasis, attributed: "attributed" })}>
                View attributed orders
              </Link>
            </Button>
            <Button
              asChild
              variant="outline"
              className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
            >
              <Link href={buildOrderExplorerHref({ range: data.range, dateBasis: data.dateBasis })}>
                View all orders in this period
              </Link>
            </Button>
          </div>
        </div>
      </PageCard>

      {noOrders ? (
        <PageCard>
          <p className="text-sm text-copy-65">
            No commerce orders were recorded in this date range.
          </p>
        </PageCard>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {CONVERSION_COUNT_CARDS.map((card) => (
              <ConversionMetricCard
                key={card.key}
                label={card.label}
                subtext={card.subtext}
                value={data[card.key]}
              />
            ))}
          </div>

          {noAttributionYet && (
            <PageCard>
              <p className="text-sm text-copy-65">
                Orders have been ingested, but none in this range have exact SQRATCH
                attribution yet.
              </p>
            </PageCard>
          )}

          {!noAttributionYet && <>
          <div className="grid gap-4 lg:grid-cols-3">
            <MoneyRowsCard {...ORDER_VALUE_LABELS.attributedOrderValue} rows={data.attributedOrderValueByCurrency} />
            <MoneyRowsCard {...ORDER_VALUE_LABELS.refunded} rows={data.refundedAttributedValueByCurrency} />
            <MoneyRowsCard {...ORDER_VALUE_LABELS.currentNet} rows={data.currentNetAttributedOrderValueByCurrency} />
          </div>

          <FinancialStatusBreakdown
            rows={data.financialStatusBreakdown}
            cancelledOrders={data.cancelledAttributedOrders}
          />

          <ConversionTrendSection data={data} />

          <div className="grid gap-4 lg:grid-cols-2">
            <PageCard>
              <h3 className="text-lg font-semibold">By provider</h3>
              <ProviderBreakdownTable
                rows={data.attributedOrdersByProvider}
                emptyLabel="No attributed orders in this range."
              />
            </PageCard>

            <PageCard>
              <h3 className="text-lg font-semibold">By Experience</h3>
              <NamedBreakdownTable
                columnLabel="Experience"
                rows={data.attributedOrdersByExperience}
                emptyLabel="No attributed orders in this range."
              />
            </PageCard>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <PageCard>
              <h3 className="text-lg font-semibold">{ENTRY_CAMPAIGN_BREAKDOWN_TITLE}</h3>
              <p className="mt-1 text-xs text-copy-45">
                Shows only campaigns your brand owns; an order attributed through another brand&apos;s
                acquisition campaign still counts above but has nothing to name
                here.
              </p>
              <NamedBreakdownTable
                columnLabel="Entry campaign"
                rows={data.attributedOrdersByEntryCampaign}
                emptyLabel="No attributed orders in this range."
              />
            </PageCard>

            <PageCard>
              <h3 className="text-lg font-semibold">{PRODUCT_CAMPAIGN_BREAKDOWN_TITLE}</h3>
              <p className="mt-1 text-xs text-copy-45">
                Which campaign promoted the purchased product. Separate from entry
                campaign above: one order can appear in both, so the two are never
                added together.
              </p>
              <NamedBreakdownTable
                columnLabel="Product campaign"
                rows={data.attributedOrdersByProductCampaign}
                emptyLabel="No attributed orders in this range."
              />
            </PageCard>
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            <PageCard>
              <h3 className="text-lg font-semibold">By Creator</h3>
              <NamedBreakdownTable
                columnLabel="Creator"
                rows={data.attributedOrdersByCreator}
                emptyLabel="No attributed orders in this range."
              />
            </PageCard>

            <PageCard>
              <h3 className="text-lg font-semibold">By Lesson</h3>
              <NamedBreakdownTable
                columnLabel="Lesson"
                rows={data.attributedOrdersByLesson}
                emptyLabel="No attributed orders in this range."
              />
            </PageCard>

            <PageCard>
              <h3 className="text-lg font-semibold">{PRODUCT_BREAKDOWN_TITLE}</h3>
              <p className="mt-1 text-xs text-copy-45">{PRODUCT_BREAKDOWN_NOTE}</p>
              <NamedBreakdownTable
                columnLabel="Product"
                rows={data.attributedOrdersByProduct}
                emptyLabel="No attributed orders in this range."
              />
            </PageCard>
          </div>
          </>}
        </>
      )}
    </>
  );
}

/**
 * PHASE D — the daily conversion/revenue trend.
 *
 * BUCKETS are UTC calendar days, the same convention the click-analytics
 * series already uses, and every day in the range is present including zero
 * days (a skipped day would read as missing data rather than genuine zero
 * activity).
 *
 * CURRENCY IS NEVER COMBINED. One table per currency, because a single table
 * with a "revenue" column is exactly the shape that invites adding CAD to
 * USD. `UNKNOWN` gets its own table too and is rendered through the same
 * `formatMoneyRows` path, which refuses to fabricate a symbol or exponent
 * for it.
 *
 * NO CHART LIBRARY is introduced for this: a compact table with a
 * proportional bar reuses the exact idiom the click "Clicks per day" panel
 * already uses, and keeps the bundle unchanged.
 */
function ConversionTrendSection({ data }: { data: BrandConversionAnalytics }) {
  const trend = data.dailyTrend;
  if (trend.length === 0) return null;

  const currencies = currenciesInTrend(trend);
  const peakOrders = trend.reduce((peak, point) => Math.max(peak, point.attributedOrders), 0);
  const hasAnyActivity = trend.some((point) => point.attributedOrders > 0);

  return (
    <>
      <PageCard>
        <h3 className="text-lg font-semibold">Attributed conversions per day</h3>
        <p className="mt-1 text-xs text-copy-45">
          UTC days. Every day in the range is shown, including days with no attributed orders.
        </p>
        {!hasAnyActivity ? (
          <p className="mt-4 text-sm text-copy-65">
            No attributed conversions on any day in this range.
          </p>
        ) : (
          <div className="mt-4 max-h-80 overflow-y-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-copy-55">
                <tr>
                  <th scope="col" className="pb-3">Day (UTC)</th>
                  <th scope="col" className="pb-3 w-full">Attributed orders</th>
                  <th scope="col" className="pb-3 text-right whitespace-nowrap">Paid now</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-edge/10">
                {trend.map((point) => (
                  <tr key={point.date}>
                    <td className="py-2 whitespace-nowrap pr-4">{point.date}</td>
                    <td className="py-2">
                      <div className="flex items-center gap-3">
                        <div
                          className="h-2 rounded-full bg-glass-45"
                          style={{
                            width:
                              peakOrders > 0
                                ? `${Math.round((point.attributedOrders / peakOrders) * 100)}%`
                                : "0%",
                          }}
                        />
                        <span className="tabular-nums text-copy-75">{point.attributedOrders}</span>
                      </div>
                    </td>
                    <td className="py-2 text-right tabular-nums text-copy-60">
                      {point.currentlyNetPositivePaidOrders}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PageCard>

      {currencies.map((currencyCode) => (
        <ConversionTrendCurrencyTable key={currencyCode} currencyCode={currencyCode} trend={trend} />
      ))}
    </>
  );
}

/**
 * Revenue for ONE currency across the range. Amounts are rendered through
 * `formatMoneyRows`, which resolves each currency's own exponent (so JPY and
 * 3-decimal currencies are correct) and renders `UNKNOWN` as an explicit
 * minor-unit count rather than a fabricated formatted amount.
 *
 * A day where this currency had no activity shows an em dash, never `0.00` —
 * "no revenue in this currency" and "zero revenue" are different claims.
 */
function ConversionTrendCurrencyTable({
  currencyCode,
  trend,
}: {
  currencyCode: string;
  trend: ConversionDailyPoint[];
}) {
  const format = (rows: MoneyRow[]) => {
    const minor = minorForCurrency(rows, currencyCode);
    if (minor === null) return "—";
    return formatMoneyRows([{ currencyCode, minor }])[0] ?? "—";
  };

  const daysWithActivity = trend.filter(
    (point) =>
      minorForCurrency(point.attributedOrderValueByCurrency, currencyCode) !== null ||
      minorForCurrency(point.refundedAttributedValueByCurrency, currencyCode) !== null ||
      minorForCurrency(point.currentNetAttributedOrderValueByCurrency, currencyCode) !== null,
  );

  return (
    <PageCard>
      <h3 className="text-lg font-semibold">
        {currencyCode === "UNKNOWN" ? "Order value per day — unknown currency" : `Order value per day — ${currencyCode}`}
      </h3>
      <p className="mt-1 text-xs text-copy-45">
        Shown separately per currency. Amounts in different currencies are never added together.
      </p>
      {daysWithActivity.length === 0 ? (
        <p className="mt-4 text-sm text-copy-65">No order value in this currency in this range.</p>
      ) : (
        // Wide money tables scroll INSIDE their own container so the page
        // itself never overflows horizontally on mobile.
        <div className="mt-4 max-h-80 overflow-auto">
          <table className="w-full min-w-[420px] text-left text-sm">
            <thead className="text-copy-55">
              <tr>
                <th scope="col" className="pb-3">Day (UTC)</th>
                <th scope="col" className="pb-3 text-right">{TREND_COLUMN_LABELS.orderValue}</th>
                <th scope="col" className="pb-3 text-right">{TREND_COLUMN_LABELS.refunded}</th>
                <th scope="col" className="pb-3 text-right">{TREND_COLUMN_LABELS.currentNet}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-edge/10">
              {daysWithActivity.map((point) => (
                <tr key={point.date}>
                  <td className="py-2 whitespace-nowrap pr-4">{point.date}</td>
                  <td className="py-2 text-right tabular-nums whitespace-nowrap">
                    {format(point.attributedOrderValueByCurrency)}
                  </td>
                  <td className="py-2 text-right tabular-nums whitespace-nowrap text-amber-700 dark:text-amber-200/80">
                    {format(point.refundedAttributedValueByCurrency)}
                  </td>
                  <td className="py-2 text-right tabular-nums whitespace-nowrap">
                    {format(point.currentNetAttributedOrderValueByCurrency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </PageCard>
  );
}

function ConversionMetricCard({
  label,
  subtext,
  value,
}: {
  label: string;
  subtext: string;
  value: number;
}) {
  return (
    <PageCard>
      <p className="text-sm text-copy-55">{label}</p>
      <p className="mt-2 text-4xl font-semibold">{value}</p>
      <p className="mt-2 text-xs text-copy-45">{subtext}</p>
    </PageCard>
  );
}

/**
 * Renders a `MoneyRow[]` as one independently-labelled line per currency —
 * see `formatMoneyRows`'s own header for why these are never summed. An
 * empty array renders an explicit "no revenue" sentence rather than a
 * fabricated `$0.00`, since an empty array is not evidence of a known
 * currency at zero.
 */
function MoneyRowsCard({
  title,
  definition,
  rows,
}: {
  title: string;
  definition: string;
  rows: MoneyRow[];
}) {
  const lines = formatMoneyRows(rows);
  return (
    <PageCard>
      <h3 className="text-lg font-semibold">{title}</h3>
      <p className="mt-1 text-xs text-copy-45">{definition}</p>
      {lines.length === 0 ? (
        <p className="mt-3 text-sm text-copy-65">No attributed order value in this range.</p>
      ) : (
        <ul className="mt-3 space-y-1 text-sm">
          {lines.map((line) => (
            <li key={line} className="tabular-nums text-copy-85">
              {line}
            </li>
          ))}
        </ul>
      )}
    </PageCard>
  );
}

function ProviderBreakdownTable({
  rows,
  emptyLabel,
}: {
  rows: ProviderBreakdownRow[];
  emptyLabel: string;
}) {
  if (rows.length === 0) {
    return <p className="mt-4 text-sm text-copy-55">{emptyLabel}</p>;
  }
  return (
    <div className="mt-4 overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-copy-55">
          <tr>
            <th className="pb-3">Platform</th>
            <th className="pb-3 text-right">Orders</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-edge/10">
          {rows.map((row) => (
            <tr key={row.id}>
              <td className="py-2 pr-4">{providerLabel(row.id)}</td>
              <td className="py-2 text-right tabular-nums">{row.orders}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Reasonable footprint for a breakdown that could otherwise grow unbounded. */
const CONVERSION_BREAKDOWN_DISPLAY_LIMIT = 10;

function NamedBreakdownTable({
  columnLabel,
  rows,
  emptyLabel,
}: {
  columnLabel: string;
  rows: NamedBreakdownRow[];
  emptyLabel: string;
}) {
  if (rows.length === 0) {
    return <p className="mt-4 text-sm text-copy-55">{emptyLabel}</p>;
  }
  const visible = rows.slice(0, CONVERSION_BREAKDOWN_DISPLAY_LIMIT);
  const hiddenCount = rows.length - visible.length;
  return (
    <div className="mt-4 overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-copy-55">
          <tr>
            <th className="pb-3">{columnLabel}</th>
            <th className="pb-3 text-right">Orders</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-edge/10">
          {visible.map((row) => (
            <tr key={row.id}>
              <td className="py-2 pr-4">{row.name ?? "Unavailable"}</td>
              <td className="py-2 text-right tabular-nums">{row.orders}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {hiddenCount > 0 && (
        <p className="mt-2 text-xs text-copy-45">+{hiddenCount} more not shown.</p>
      )}
    </div>
  );
}

function BreakdownTable({
  columnLabel,
  rows,
  emptyLabel,
}: {
  columnLabel: string;
  rows: Array<{ key: string; label: string; clicks: number }>;
  emptyLabel: string;
}) {
  if (rows.length === 0) {
    return <p className="mt-4 text-sm text-copy-55">{emptyLabel}</p>;
  }

  return (
    <div className="mt-4 overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-copy-55">
          <tr>
            <th className="pb-3">{columnLabel}</th>
            <th className="pb-3 text-right">Clicks</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-edge/10">
          {rows.map((row) => (
            <tr key={row.key}>
              <td className="py-2 pr-4">{row.label}</td>
              <td className="py-2 text-right tabular-nums">{row.clicks}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * A truncated distinct count is a LOWER BOUND, never an exact figure — the
 * server stops sampling at a ceiling. Rendering it as "50000+" keeps the claim
 * honest at a glance.
 */
function formatBounded(count: BoundedCount) {
  return count.truncated ? `${count.value}+` : count.value;
}

function MetricCard({
  label,
  value,
  hint,
}: {
  label: string;
  // Widened from `number` so a bounded count can render as "50000+". Existing
  // callers pass a number and are unaffected.
  value: number | string;
  hint?: string;
}) {
  return (
    <PageCard>
      <p className="text-sm text-copy-55">{label}</p>
      <p className="mt-2 text-4xl font-semibold">{value}</p>
      {hint && <p className="mt-1 text-xs text-copy-45">{hint}</p>}
    </PageCard>
  );
}
