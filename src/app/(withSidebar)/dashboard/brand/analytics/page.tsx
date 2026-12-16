"use client";

import { DateBasisNotes, DateBasisSelect } from "@/components/commerce/date-basis-select";
import { parseOrderDateBasis, type OrderDateBasis } from "@/lib/commerce/order-date-basis";
import { useEffect, useMemo, useRef, useState } from "react";
import { useUrlFilters } from "@/hooks/use-url-filters";
import { FunnelStageCounts } from "@/components/analytics/funnel-stage-counts";
import Link from "next/link";
import { BrandPageShell } from "@/components/brand/page-shell";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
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

import {
  ANALYTICS_PRESETS,
  activePreset,
  brandAnalyticsDateError,
  defaultBrandAnalyticsDates,
  presetRange,
} from "@/lib/commerce/brand-analytics-filters";
import { describeAttributedOrders, isAttributionUnavailable } from "@/lib/commerce/conversion-analytics-client";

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
    lessonCompletions: number | null;
    videoFinishes: number;
    shopClicks: number;
  };
  byCampaign: Array<{
    id: string;
    name: string;
    slug: string;
    scans: number;
    unlocks: number;
    lessonStarts: number;
    lessonCompletions: number | null;
    videoFinishes: number;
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
  // `overview` is the whole-brand engagement for the period and never carries a campaign,
  // so the top numbers cannot silently shrink when a campaign is picked below.
  // `campaignData` is the campaign-filtered report, requested only when a campaign is chosen.
  const [overview, setOverview] = useState<AnalyticsResponse | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [campaignData, setCampaignData] = useState<AnalyticsResponse | null>(null);
  const [campaignError, setCampaignError] = useState<string | null>(null);
  const data = filters.campaignId ? campaignData : overview;
  const error = filters.campaignId ? campaignError : overviewError;
  // Each report reloads on its own, so one failed request never needs a page refresh.
  const [overviewReload, setOverviewReload] = useState(0);
  const [campaignReload, setCampaignReload] = useState(0);
  const [commerceReload, setCommerceReload] = useState(0);
  const [conversionReload, setConversionReload] = useState(0);
  const engagementRef = useRef<HTMLDivElement | null>(null);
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

  // Whole-brand engagement for the period. Never carries `campaignId`.
  useEffect(() => {
    let active = true;
    setOverview(null);
    setOverviewError(null);
    if (dateError) return;
    async function load() {
      try {
        const query = new URLSearchParams();
        if (filters.dateFrom) query.set("dateFrom", filters.dateFrom);
        if (filters.dateTo) query.set("dateTo", filters.dateTo);
        const result = await fetchJson<AnalyticsResponse>(`/api/brand/analytics?${query.toString()}`);
        if (!active) return;
        setOverview(result);
        setCampaigns(result.campaigns);
      } catch (loadError) {
        if (!active) return;
        setOverviewError(getErrorMessage(loadError, "Failed to load brand analytics."));
      }
    }
    void load();
    return () => { active = false; };
  }, [filters.dateFrom, filters.dateTo, dateError, overviewReload]);

  // Campaign-filtered engagement, only when a campaign is chosen.
  useEffect(() => {
    let active = true;
    setCampaignData(null);
    setCampaignError(null);
    if (dateError || !filters.campaignId) return;
    async function load() {
      try {
        const query = new URLSearchParams();
        query.set("campaignId", filters.campaignId);
        if (filters.dateFrom) query.set("dateFrom", filters.dateFrom);
        if (filters.dateTo) query.set("dateTo", filters.dateTo);
        const result = await fetchJson<AnalyticsResponse>(`/api/brand/analytics?${query.toString()}`);
        if (!active) return;
        setCampaignData(result);
      } catch (loadError) {
        if (!active) return;
        setCampaignError(getErrorMessage(loadError, "Failed to load brand analytics."));
      }
    }
    void load();
    return () => { active = false; };
  }, [filters.campaignId, filters.dateFrom, filters.dateTo, dateError, campaignReload]);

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
  }, [filters.dateFrom, filters.dateTo, dateError, commerceReload]);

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
  }, [filters.dateFrom, filters.dateTo, dateError, dateBasis, conversionReload]);

  return (
    <BrandPageShell
      title="Brand Analytics"
      description="Track scans, unlocks, lesson engagement, and shop clicks across brand-owned campaigns."
    >
      <div className="rounded-2xl border border-edge/15 bg-glass-6 px-5 py-4 backdrop-blur-xl">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-1.5">
            <span className="flex h-4 items-center text-xs font-medium text-copy-70">
              Period
            </span>
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Period">
              {ANALYTICS_PRESETS.map((days) => {
                const selected = activePreset(filters.dateFrom, filters.dateTo, new Date()) === days;
                return (
                  <Button
                    key={days}
                    type="button"
                    variant={selected ? "default" : "outline"}
                    aria-pressed={selected}
                    onClick={() => setFilters((current) => ({ ...current, ...presetRange(days, new Date()) }))}
                    className={
                      selected
                        ? "h-9 rounded-full px-4"
                        : "h-9 rounded-full border-edge/15 bg-inset/20 px-4 text-ink hover:bg-glass-10"
                    }
                  >
                    Last {days} days
                  </Button>
                );
              })}
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:items-start lg:gap-3">
            <label htmlFor="analytics-from" className="block space-y-1.5">
              <span className="flex h-4 items-center text-xs font-medium text-copy-70">From</span>
              <input
                id="analytics-from"
                type="date"
                value={filters.dateFrom}
                onChange={(event) => setFilters((current) => ({ ...current, dateFrom: event.target.value }))}
                className="block h-9 w-full rounded-lg border border-edge/15 bg-inset/20 px-3 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:w-[164px]"
              />
            </label>
            <label htmlFor="analytics-to" className="block space-y-1.5">
              <span className="flex h-4 items-center text-xs font-medium text-copy-70">To</span>
              <input
                id="analytics-to"
                type="date"
                value={filters.dateTo}
                onChange={(event) => setFilters((current) => ({ ...current, dateTo: event.target.value }))}
                className="block h-9 w-full rounded-lg border border-edge/15 bg-inset/20 px-3 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:w-[164px]"
              />
            </label>
          </div>
        </div>
        <p className="mt-3 border-t border-edge/10 pt-2.5 text-xs text-copy-50">
          {activePreset(filters.dateFrom, filters.dateTo, new Date()) === null ? "Custom range. " : ""}
          UTC calendar days. Applies to every section below.
        </p>
        {dateError && <p role="alert" className="mt-2.5 text-sm text-amber-700 dark:text-amber-300">{dateError}</p>}
      </div>

      {!dateError && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="Overview">
          <MetricCard
            label="Scans"
            value={overview ? overview.totals.scans : overviewError ? "—" : "…"}
          />
          <MetricCard
            label="Recorded video finishes"
            value={overview ? overview.totals.videoFinishes : overviewError ? "—" : "…"}
            hint="Player events tagged to your campaigns."
          />
          <MetricCard
            label="Product clicks"
            value={commerce ? commerce.totals.clicks : commerceError ? "—" : "…"}
          />
          <MetricCard
            label="Attributed orders"
            value={conversion ? attributedOrdersView(conversion).value : conversionError ? "—" : "…"}
            hint={conversion ? attributedOrdersView(conversion).note ?? undefined : undefined}
          />
        </div>
      )}

      {!dateError && <>
      <div ref={engagementRef} />
      <div className="rounded-2xl border border-edge/15 bg-glass-6 px-5 py-4 backdrop-blur-xl">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">Engagement</h2>
            <p id="campaign-filter-scope" className="mt-0.5 text-sm text-copy-65">
              Campaign filters engagement only. Product clicks and conversions cover the whole brand.
            </p>
            <ReportScopeCaption meta={parseReportMeta(data?.meta)} />
          </div>
          <label
            htmlFor="analytics-campaign"
            className="flex w-full flex-col gap-1.5 text-xs font-medium text-copy-70 sm:flex-row sm:items-center sm:gap-2.5 md:w-auto md:shrink-0"
          >
            <span className="shrink-0">Campaign</span>
            <div className="relative w-full sm:w-56 md:w-64">
              <select
                id="analytics-campaign"
                aria-describedby="campaign-filter-scope"
                value={filters.campaignId}
                onChange={(event) => setFilters((current) => ({ ...current, campaignId: event.target.value }))}
                className="block h-9 w-full appearance-none rounded-lg border border-edge/15 bg-inset/20 pl-3 pr-9 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <option value="">All campaigns</option>
                {campaigns.map((campaign) => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}
              </select>
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-copy-55"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </div>
          </label>
        </div>
      </div>

      {overviewError && filters.campaignId ? (
        <AnalyticsCard>
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">
            {overviewError}{" "}
            <button type="button" className="underline" onClick={() => setOverviewReload((n) => n + 1)}>
              Retry
            </button>
          </p>
        </AnalyticsCard>
      ) : null}

      {error && (
        <AnalyticsCard>
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">
            {error}{" "}
            <button
              type="button"
              className="underline"
              onClick={() => (filters.campaignId ? setCampaignReload((n) => n + 1) : setOverviewReload((n) => n + 1))}
            >
              Retry
            </button>
          </p>
        </AnalyticsCard>
      )}

      {!data && !error ? (
        <div className="rounded-2xl border border-edge/15 bg-glass-6 px-5 py-3.5 backdrop-blur-xl">
          <p className="text-sm text-copy-65">Loading analytics...</p>
        </div>
      ) : data ? (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
            <MetricCard label="Scans" value={data.totals.scans} />
            <MetricCard label="Unlocks" value={data.totals.unlocks} />
            <MetricCard label="Lesson starts" value={data.totals.lessonStarts} />
            <MetricCard
              label="Recorded video finishes"
              value={data.totals.videoFinishes}
              hint="Player-reported video ends. Not lesson completions: a lesson with a checkpoint is only complete after the correct answer."
            />
            <MetricCard
              label="Campaign-attributed lesson completions"
              value={data.totals.lessonCompletions ?? "—"}
              hint="Unavailable. Historical records cannot verify which campaign was tied to first lesson credit."
            />
            <MetricCard label="Shop clicks" value={data.totals.shopClicks} />
          </div>

          {Object.values(data.totals).every((value) => value === 0 || value === null) ? (
            <div className="rounded-2xl border border-edge/15 bg-glass-6 px-5 py-3.5 backdrop-blur-xl">
              <p className="text-sm text-copy-65">No engagement was recorded in this date range.</p>
            </div>
          ) : <AnalyticsCard>
            <h2 className="text-lg font-semibold">By campaign</h2>
            <TableDisclosure title="By campaign" rowCount={data.byCampaign.length}>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead className="text-copy-55">
                  <tr>
                    <th className="pb-3">Campaign</th>
                    <th className="pb-3">Scans</th>
                    <th className="pb-3">Unlocks</th>
                    <th className="pb-3">Starts</th>
                    <th className="pb-3">Video finishes</th>
                    <th className="pb-3">Attributed completions</th>
                    <th className="pb-3">Shop clicks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-edge/10">
                  {data.byCampaign.map((row) => (
                    <tr key={row.id}>
                      <td className="py-3">
                        <button
                          type="button"
                          className="text-left"
                          title="Show this campaign's engagement"
                          onClick={() => {
                            setFilters((current) => ({ ...current, campaignId: row.id }));
                            engagementRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                          }}
                        >
                          <p className="font-medium underline-offset-2 hover:underline">{row.name}</p>
                          <p className="text-xs text-copy-45">/{row.slug}</p>
                        </button>
                      </td>
                      <td className="py-3">{row.scans}</td>
                      <td className="py-3">{row.unlocks}</td>
                      <td className="py-3">{row.lessonStarts}</td>
                      <td className="py-3">{row.videoFinishes}</td>
                      <td className="py-3">{row.lessonCompletions ?? <span aria-label="Attribution unavailable">—</span>}</td>
                      <td className="py-3">{row.shopClicks}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </TableDisclosure>
          </AnalyticsCard>}
        </>
      ) : null}

      <FunnelStageCounts
        endpoint="/api/brand/analytics/funnel"
        filters={{ dateFrom: filters.dateFrom, dateTo: filters.dateTo, dateBasis, campaignId: filters.campaignId }}
      />

      <CommerceClickSection data={commerce} error={commerceError} campaignFilterId={filters.campaignId} onRetry={() => setCommerceReload((n) => n + 1)} />

      <ConversionAnalyticsSection
        data={conversion}
        error={conversionError}
        loading={conversionLoading}
        dateBasis={dateBasis}
        onDateBasisChange={setDateBasis}
        campaignFilterId={filters.campaignId}
        onRetry={() => setConversionReload((n) => n + 1)}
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
  onRetry,
}: {
  data: CommerceAnalyticsResponse | null;
  error: string | null;
  campaignFilterId: string;
  onRetry: () => void;
}) {
  if (error) {
    return (
      <div className="rounded-2xl border border-edge/15 bg-glass-6 px-5 py-4 backdrop-blur-xl">
        <h2 className="text-lg font-semibold">Product clicks</h2>
        <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">
          {error}{" "}
          <button type="button" className="underline" onClick={onRetry}>Retry</button>
        </p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-2xl border border-edge/15 bg-glass-6 px-5 py-4 backdrop-blur-xl">
        <h2 className="text-lg font-semibold">Product clicks</h2>
        <p className="mt-2 text-sm text-copy-65">Loading product clicks...</p>
      </div>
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
      <div className="rounded-2xl border border-edge/15 bg-glass-6 px-5 py-4 backdrop-blur-xl">
        <h2 className="text-lg font-semibold">Product clicks</h2>
        <p className="mt-0.5 text-sm text-copy-65">
          Outbound clicks on your products across every experience.
        </p>
        <ReportScopeCaption meta={parseReportMeta(data.meta)} campaignFilterId={campaignFilterId} />
        <p className="mt-1.5 text-xs leading-relaxed text-copy-45">
          Product clicks record outbound traffic separately from attributed
          conversions. Orders and order value are counted only when SQRATCH has
          exact attribution evidence from the commerce integration — see
          &quot;{CONVERSION_SECTION_TITLE}&quot; below.
        </p>
      </div>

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
        <div className="rounded-2xl border border-edge/15 bg-glass-6 px-5 py-3.5 backdrop-blur-xl">
          <p className="text-sm text-copy-65">
            No product clicks were recorded in this date range.
          </p>
        </div>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <AnalyticsCard>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-base font-semibold">Clicks per day</h3>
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
              <TableDisclosure title="Clicks per day" rowCount={data.timeSeries.length}>
              <div className="max-h-72 overflow-y-auto pr-1">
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
              </TableDisclosure>
            </AnalyticsCard>

            {/* The headline ranking stays in view; the platform, surface, campaign, experience and lesson
                splits are drill-downs and mount only when opened. */}
            <AnalyticsCard>
              <h3 className="text-base font-semibold">Top products</h3>
              <BreakdownTable
                columnLabel="Product"
                rows={data.topProducts.map((row) => ({
                  key: row.id,
                  label: row.name || "Untitled product",
                  clicks: row.clicks,
                }))}
                emptyLabel="No product clicks in this range."
              />
            </AnalyticsCard>
          </div>

          <ClickBreakdowns>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-edge/10 bg-inset/20 p-4">
              <h3 className="text-base font-semibold">Where the click happened</h3>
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
            </div>

            <div className="rounded-xl border border-edge/10 bg-inset/20 p-4">
              <h3 className="text-base font-semibold">Commerce platform</h3>
              <BreakdownTable
                columnLabel="Platform"
                rows={data.providerBreakdown.map((row) => ({
                  key: row.provider,
                  label: row.provider === "UNKNOWN" ? "Not recorded" : row.provider,
                  clicks: row.clicks,
                }))}
                emptyLabel="No platform data."
              />
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-edge/10 bg-inset/20 p-4">
              <h3 className="text-base font-semibold">Entry campaign</h3>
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
            </div>

            <div className="rounded-xl border border-edge/10 bg-inset/20 p-4">
              <h3 className="text-base font-semibold">Product campaign</h3>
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
            </div>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <div className="rounded-xl border border-edge/10 bg-inset/20 p-4">
              <h3 className="text-base font-semibold">Top experiences</h3>
              <BreakdownTable
                columnLabel="Experience"
                rows={data.topExperiences.map((row) => ({
                  key: row.id,
                  label: row.name || "Untitled experience",
                  clicks: row.clicks,
                }))}
                emptyLabel="No experience clicks in this range."
              />
            </div>

            <div className="rounded-xl border border-edge/10 bg-inset/20 p-4">
              <h3 className="text-base font-semibold">Top lessons</h3>
              <BreakdownTable
                columnLabel="Lesson"
                rows={data.topLessons.map((row) => ({
                  key: row.id,
                  label: row.name || "Untitled lesson",
                  clicks: row.clicks,
                }))}
                emptyLabel="No lesson clicks in this range."
              />
            </div>
          </div>
          </ClickBreakdowns>
        </>
      )}
    </>
  );
}

/** Collapsed drill-downs for the click report (same disclosure pattern as the other pages). */
function ClickBreakdowns({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="overflow-hidden rounded-2xl border border-edge/15 bg-glass-6 backdrop-blur-xl"
    >
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between gap-3 px-5 py-3.5 text-left text-sm transition-colors hover:bg-glass-5">
        <span>
          <span className="font-medium text-ink">Breakdowns</span>
          <span className="text-copy-60"> &middot; place, platform, campaigns, experiences, lessons</span>
        </span>
        <span className="flex items-center gap-1.5 text-xs text-copy-65">
          <span>{open ? "Hide" : "Show"}</span>
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`size-4 transition-transform duration-200 ${open ? "rotate-180" : ""}`}
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {open ? <div className="space-y-4 border-t border-edge/10 px-5 py-4">{children}</div> : null}
      </CollapsibleContent>
    </Collapsible>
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
  onRetry,
}: {
  data: BrandConversionAnalytics | null;
  error: string | null;
  loading: boolean;
  dateBasis: OrderDateBasis;
  onDateBasisChange: (next: OrderDateBasis) => void;
  campaignFilterId: string;
  onRetry: () => void;
}) {
  if (error) {
    return (
      <div className="rounded-2xl border border-edge/15 bg-glass-6 px-5 py-4 backdrop-blur-xl">
        <h2 className="text-lg font-semibold">{CONVERSION_SECTION_TITLE}</h2>
        <DateBasisSelect value={dateBasis} onChange={onDateBasisChange} />
        <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">
          {error}{" "}
          <button type="button" className="underline" onClick={onRetry}>Retry</button>
        </p>
      </div>
    );
  }

  if (loading || !data) {
    return (
      <div className="rounded-2xl border border-edge/15 bg-glass-6 px-5 py-4 backdrop-blur-xl">
        <h2 className="text-lg font-semibold">{CONVERSION_SECTION_TITLE}</h2>
        <DateBasisSelect value={dateBasis} onChange={onDateBasisChange} />
        <p className="mt-3 text-sm text-copy-65">Loading conversion analytics...</p>
      </div>
    );
  }

  const noOrders = data.totalIngestedOrders === 0;
  const noAttributionYet = !noOrders && data.attributedOrders === 0;

  return (
    <>
      <div className="rounded-2xl border border-edge/15 bg-glass-6 px-5 py-4 backdrop-blur-xl">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold">{CONVERSION_SECTION_TITLE}</h2>
            <p className="mt-0.5 text-sm text-copy-65">
              Orders and order value, counted as attributed only when SQRATCH has exact
              attribution evidence from the commerce integration.
            </p>
            <ReportScopeCaption meta={data.meta} campaignFilterId={campaignFilterId} />
            <AttributionNote />
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {/* PHASE D7 — deep-links into the Order Explorer already filtered
                to attributed orders. Analytics stays READ-ONLY: there are
                deliberately no Catch Up / Reconcile / webhook controls here. */}
            {/* Hidden when no provider in the period can attribute orders: the link would open an
                empty list that reads as missed sales (the all-orders link below stays). */}
            {!isAttributionUnavailable(data) ? (
            <Button
              asChild
              size="sm"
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
            ) : null}
            <Button
              asChild
              size="sm"
              variant="outline"
              className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
            >
              <Link href={buildOrderExplorerHref({ range: data.range, dateBasis: data.dateBasis })}>
                View all orders in this period
              </Link>
            </Button>
          </div>
        </div>
        <div className="mt-3 border-t border-edge/10 pt-3">
          <DateBasisSelect value={dateBasis} onChange={onDateBasisChange} className="" />
          <DateBasisNotes basis={data.dateBasis} fallbackOrderCount={data.fallbackOrderCount} />
        </div>
      </div>

      {noOrders ? (
        <div className="rounded-2xl border border-edge/15 bg-glass-6 px-5 py-3.5 backdrop-blur-xl">
          <p className="text-sm text-copy-65">
            No commerce orders were recorded in this date range.
          </p>
        </div>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {CONVERSION_COUNT_CARDS.map((card) => (
              <ConversionMetricCard
                key={card.key}
                label={card.label}
                subtext={card.subtext}
                value={
                  card.key !== "totalIngestedOrders" && isAttributionUnavailable(data)
                    ? "Not available"
                    : data[card.key]
                }
              />
            ))}
          </div>

          {noAttributionYet && (
            <div className="rounded-2xl border border-edge/15 bg-glass-6 px-5 py-3.5 backdrop-blur-xl">
              <p className="text-sm text-copy-65">
                {attributedOrdersView(data).note ??
                  "Orders have been ingested, but none in this range have exact SQRATCH attribution yet."}
              </p>
            </div>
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
            <AnalyticsCard>
              <h3 className="text-base font-semibold">By provider</h3>
              <ProviderBreakdownTable
                rows={data.attributedOrdersByProvider}
                emptyLabel="No attributed orders in this range."
                disclosureTitle="By provider"
              />
            </AnalyticsCard>

            <AnalyticsCard>
              <h3 className="text-base font-semibold">By Experience</h3>
              <NamedBreakdownTable
                columnLabel="Experience"
                rows={data.attributedOrdersByExperience}
                emptyLabel="No attributed orders in this range."
                disclosureTitle="By Experience"
              />
            </AnalyticsCard>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <AnalyticsCard>
              <h3 className="text-base font-semibold">{ENTRY_CAMPAIGN_BREAKDOWN_TITLE}</h3>
              <p className="mt-1 text-xs text-copy-45">
                Shows only campaigns your brand owns; an order attributed through another brand&apos;s
                acquisition campaign still counts above but has nothing to name
                here.
              </p>
              <NamedBreakdownTable
                columnLabel="Entry campaign"
                rows={data.attributedOrdersByEntryCampaign}
                emptyLabel="No attributed orders in this range."
                disclosureTitle={ENTRY_CAMPAIGN_BREAKDOWN_TITLE}
              />
            </AnalyticsCard>

            <AnalyticsCard>
              <h3 className="text-base font-semibold">{PRODUCT_CAMPAIGN_BREAKDOWN_TITLE}</h3>
              <p className="mt-1 text-xs text-copy-45">
                Which campaign promoted the purchased product. Separate from entry
                campaign above: one order can appear in both, so the two are never
                added together.
              </p>
              <NamedBreakdownTable
                columnLabel="Product campaign"
                rows={data.attributedOrdersByProductCampaign}
                emptyLabel="No attributed orders in this range."
                disclosureTitle={PRODUCT_CAMPAIGN_BREAKDOWN_TITLE}
              />
            </AnalyticsCard>
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            <AnalyticsCard>
              <h3 className="text-base font-semibold">By Creator</h3>
              <NamedBreakdownTable
                columnLabel="Creator"
                rows={data.attributedOrdersByCreator}
                emptyLabel="No attributed orders in this range."
                disclosureTitle="By Creator"
              />
            </AnalyticsCard>

            <AnalyticsCard>
              <h3 className="text-base font-semibold">By Lesson</h3>
              <NamedBreakdownTable
                columnLabel="Lesson"
                rows={data.attributedOrdersByLesson}
                emptyLabel="No attributed orders in this range."
                disclosureTitle="By Lesson"
              />
            </AnalyticsCard>

            <AnalyticsCard>
              <h3 className="text-base font-semibold">{PRODUCT_BREAKDOWN_TITLE}</h3>
              <p className="mt-1 text-xs text-copy-45">{PRODUCT_BREAKDOWN_NOTE}</p>
              <NamedBreakdownTable
                columnLabel="Product"
                rows={data.attributedOrdersByProduct}
                emptyLabel="No attributed orders in this range."
                disclosureTitle={PRODUCT_BREAKDOWN_TITLE}
              />
            </AnalyticsCard>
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
      <AnalyticsCard>
        <h3 className="text-base font-semibold">Attributed conversions per day</h3>
        <p className="mt-1 text-xs text-copy-45">
          UTC days. Every day in the range is shown, including days with no attributed orders.
        </p>
        {!hasAnyActivity ? (
          <p className="mt-4 text-sm text-copy-65">
            No attributed conversions on any day in this range.
          </p>
        ) : (
          <TableDisclosure title="Attributed conversions per day" rowCount={trend.length}>
          <div className="max-h-80 overflow-y-auto">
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
          </TableDisclosure>
        )}
      </AnalyticsCard>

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

  const title =
    currencyCode === "UNKNOWN" ? "Order value per day — unknown currency" : `Order value per day — ${currencyCode}`;
  const daysWithActivity = trend.filter(
    (point) =>
      minorForCurrency(point.attributedOrderValueByCurrency, currencyCode) !== null ||
      minorForCurrency(point.refundedAttributedValueByCurrency, currencyCode) !== null ||
      minorForCurrency(point.currentNetAttributedOrderValueByCurrency, currencyCode) !== null,
  );

  return (
    <AnalyticsCard>
      <h3 className="text-base font-semibold">{title}</h3>
      <p className="mt-1 text-xs text-copy-45">
        Shown separately per currency. Amounts in different currencies are never added together.
      </p>
      {daysWithActivity.length === 0 ? (
        <p className="mt-4 text-sm text-copy-65">No order value in this currency in this range.</p>
      ) : (
        // Wide money tables scroll INSIDE their own container so the page
        // itself never overflows horizontally on mobile.
        <TableDisclosure title={title} rowCount={daysWithActivity.length}>
        <div className="max-h-80 overflow-auto">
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
        </TableDisclosure>
      )}
    </AnalyticsCard>
  );
}

function ConversionMetricCard({
  label,
  subtext,
  value,
}: {
  label: string;
  subtext: string;
  value: number | string;
}) {
  return (
    <div className="rounded-2xl border border-edge/15 bg-glass-6 p-5 backdrop-blur-xl">
      <p className="text-sm text-copy-55">{label}</p>
      <p className={`mt-2 font-semibold tabular-nums ${typeof value === "string" ? "text-xl text-copy-65" : "text-3xl"}`}>
        {value}
      </p>
      <p className="mt-2 text-xs leading-relaxed text-copy-45">{subtext}</p>
    </div>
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
    <AnalyticsCard>
      <h3 className="text-base font-semibold">{title}</h3>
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
    </AnalyticsCard>
  );
}

function ProviderBreakdownTable({
  rows,
  emptyLabel,
  disclosureTitle,
}: {
  rows: ProviderBreakdownRow[];
  emptyLabel: string;
  disclosureTitle?: string;
}) {
  if (rows.length === 0) {
    return <p className="mt-4 text-sm text-copy-55">{emptyLabel}</p>;
  }
  const table = (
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
  return disclosureTitle ? (
    <TableDisclosure title={disclosureTitle} rowCount={rows.length}>{table}</TableDisclosure>
  ) : (
    table
  );
}

/** Reasonable footprint for a breakdown that could otherwise grow unbounded. */
const CONVERSION_BREAKDOWN_DISPLAY_LIMIT = 10;

function NamedBreakdownTable({
  columnLabel,
  rows,
  emptyLabel,
  disclosureTitle,
}: {
  columnLabel: string;
  rows: NamedBreakdownRow[];
  emptyLabel: string;
  disclosureTitle?: string;
}) {
  if (rows.length === 0) {
    return <p className="mt-4 text-sm text-copy-55">{emptyLabel}</p>;
  }
  const visible = rows.slice(0, CONVERSION_BREAKDOWN_DISPLAY_LIMIT);
  const hiddenCount = rows.length - visible.length;
  const table = (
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
  return disclosureTitle ? (
    <TableDisclosure title={disclosureTitle} rowCount={visible.length}>{table}</TableDisclosure>
  ) : (
    table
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

function attributedOrdersView(conversion: BrandConversionAnalytics) {
  return describeAttributedOrders({
    attributedOrders: conversion.attributedOrders,
    totalIngestedOrders: conversion.totalIngestedOrders,
    storeOrdersByProvider: conversion.storeOrdersByProvider,
  });
}

function AnalyticsCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-edge/15 bg-glass-6 p-5 backdrop-blur-xl">
      {children}
    </div>
  );
}

/**
 * Labelled disclosure around a detail table. A native <details> keeps its
 * children in the DOM when closed, so the table is fully rendered either way;
 * folding it keeps the headline totals as the first thing a reader sees.
 */
function TableDisclosure({
  title,
  rowCount,
  children,
}: {
  title: string;
  rowCount: number;
  children: React.ReactNode;
}) {
  return (
    <details className="group mt-4 rounded-xl border border-edge/10 bg-inset/20">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-2.5 text-sm font-medium text-ink transition-colors hover:bg-glass-5 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 break-words">
          View table: {title}{" "}
          <span className="tabular-nums text-copy-60">
            ({rowCount} {rowCount === 1 ? "row" : "rows"})
          </span>
        </span>
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="size-4 shrink-0 text-copy-60 transition-transform duration-200 group-open:rotate-180"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>
      <div className="px-4 pb-4">{children}</div>
    </details>
  );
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
    <div className="rounded-2xl border border-edge/15 bg-glass-6 p-5 backdrop-blur-xl">
      <p className="text-sm text-copy-55">{label}</p>
      <p className="mt-2 text-3xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-1.5 text-xs leading-relaxed text-copy-45">{hint}</p>}
    </div>
  );
}
