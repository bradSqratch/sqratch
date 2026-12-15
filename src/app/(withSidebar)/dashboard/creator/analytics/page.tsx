"use client";

import { DateBasisNotes, DateBasisSelect } from "@/components/commerce/date-basis-select";
import { parseOrderDateBasis, type OrderDateBasis } from "@/lib/commerce/order-date-basis";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useUrlFilters } from "@/hooks/use-url-filters";
import { FunnelStageCounts } from "@/components/analytics/funnel-stage-counts";
import { CreatorPageShell } from "@/components/creator/page-shell";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";
import { ANALYTICS_PRESETS, activePreset, presetRange } from "@/lib/commerce/brand-analytics-filters";
import { useLatestRequest } from "@/hooks/use-latest-request";
import {
  currenciesInTrend,
  formatMoneyRows,
  minorForCurrency,
  parseCreatorConversionAnalytics,
  providerLabel,
  type ConversionDailyPoint,
  type CreatorConversionAnalytics,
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
import { describeReportScope, parseReportMeta } from "@/lib/report-meta";

type AnalyticsResponse = {
  /** Validated with `parseReportMeta` before use. */
  meta?: unknown;
  filters: {
    experienceId: string | null;
    dateFrom: string | null;
    dateTo: string | null;
  };
  experiences: Array<{
    id: string;
    title: string;
    slug: string;
  }>;
  /** Every experience the creator owns, regardless of the selected filter. */
  options?: {
    experiences: Array<{ id: string; title: string; slug: string }>;
  };
  /** The UTC period actually applied, including when the default window was used. */
  range?: { start: string; end: string };
  totals: {
    views: number;
    lessonStarts: number;
    lessonCompletions: number;
    videoFinishes?: number;
    questions: number;
    lessonsCompletedInPeriod: number;
    lessonsCurrentlyComplete: number;
    completionDateNotRecorded: number;
  };
  byExperience: Array<{
    id: string;
    title: string;
    slug: string;
    views: number;
    lessonStarts: number;
    lessonCompletions: number;
    videoFinishes?: number;
    questions: number;
  }>;
};

/**
 * Phase 11: the CLICK-ONLY commerce shape returned by
 * `/api/creator/analytics/commerce`.
 *
 * Every field here is a click count. SQRATCH cannot observe anything after a
 * visitor leaves for a merchant page, so this panel reports outbound clicks
 * only and the server-supplied `note` states plainly what is not measured.
 *
 * "Campaign entry" and "Direct entry" describe HOW the visitor arrived. They
 * are never merged with, or relabelled as, the campaign that authorized a
 * clicked product — those are two different questions about one click.
 */
type CommerceAnalyticsResponse = {
  /** Validated with `parseReportMeta` before use. */
  meta?: unknown;
  range: { start: string; end: string };
  filters: { experienceId: string | null; limit: number };
  totals: {
    clicks: number;
    uniqueSessions: { value: number; truncated: boolean };
    uniqueUsers: { value: number; truncated: boolean };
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
  topProducts: Array<{ id: string; name: string | null; clicks: number }>;
  topLessons: Array<{ id: string; title: string | null; clicks: number }>;
  topExperiences?: Array<{ id: string; title: string | null; clicks: number }>;
  note: string;
};

const SURFACE_LABELS: Record<string, string> = {
  BRAND_STOREFRONT: "Brand storefront",
  CAMPAIGN_PRODUCT: "Campaign product",
  LESSON: "Lesson",
  UNKNOWN: "Unknown",
};

export default function CreatorAnalyticsPage() {
  // Dates, the chosen experience and the order-date basis live in the URL so a
  // refresh or shared link keeps the same view.
  const [urlFilters, setUrlFilters] = useUrlFilters({ experienceId: "", dateFrom: "", dateTo: "", dateBasis: "provider" });
  const { experienceId, dateFrom, dateTo } = urlFilters;
  const filters = useMemo(() => ({ experienceId, dateFrom, dateTo }), [experienceId, dateFrom, dateTo]);
  const setFilters = (update: (current: typeof filters) => typeof filters) => setUrlFilters(update(filters));
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  // Disclosure state lives here, not in the sections: a refresh, an error and Retry can unmount a
  // section, and a reader's open/closed choices must survive that.
  const [experienceTableOpen, setExperienceTableOpen] = useState(false);
  const [clickDetailsOpen, setClickDetailsOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Selector options are kept apart from any one response: they list every
  // owned experience, survive a failed reload, and are never narrowed by the
  // current filter.
  const [experienceOptions, setExperienceOptions] = useState<
    Array<{ id: string; title: string; slug: string }>
  >([]);
  // One stale-response guard per independent panel. A slow response for an
  // earlier filter can never overwrite the data for the current one.
  const beginEngagement = useLatestRequest();
  const beginCommerce = useLatestRequest();
  const beginConversion = useLatestRequest();
  const [commerce, setCommerce] = useState<CommerceAnalyticsResponse | null>(
    null,
  );
  const [commerceError, setCommerceError] = useState<string | null>(null);
  const [commerceLoading, setCommerceLoading] = useState(true);

  // PHASE 24 — the conversion/revenue panel is its OWN loading/error/data
  // state: a failure here must never blank the experience or click panels
  // above, and vice versa.
  const [conversion, setConversion] = useState<CreatorConversionAnalytics | null>(null);
  const dateBasis: OrderDateBasis = parseOrderDateBasis(urlFilters.dateBasis) ?? "provider";
  const setDateBasis = (basis: OrderDateBasis) => setUrlFilters({ dateBasis: basis });
  const [conversionError, setConversionError] = useState<string | null>(null);
  const [conversionLoading, setConversionLoading] = useState(true);

  const load = useCallback(async () => {
    const request = beginEngagement();
    setError(null);
    setData(null);

    try {
      const query = new URLSearchParams();

      if (filters.experienceId) {
        query.set("experienceId", filters.experienceId);
      }
      if (filters.dateFrom) {
        query.set("dateFrom", filters.dateFrom);
      }
      if (filters.dateTo) {
        query.set("dateTo", filters.dateTo);
      }

      const result = await fetchJson<AnalyticsResponse>(
        `/api/creator/analytics?${query.toString()}`,
        { signal: request.signal },
      );
      if (!request.isCurrent()) return;
      setData(result);
      setExperienceOptions(result.options?.experiences ?? result.experiences);
    } catch (loadError) {
      if (!request.isCurrent()) return;
      setError(getErrorMessage(loadError, "Failed to load analytics."));
    }
  }, [filters, beginEngagement]);

  useEffect(() => {
    void load();
  }, [load]);

  // A parallel effect rather than an extension of `load`: the commerce panel
  // has its own endpoint, its own failure mode and its own empty state, and a
  // commerce error must not blank out the experience metrics above it.
  const loadCommerce = useCallback(async () => {
    const request = beginCommerce();
    setCommerceError(null);
    setCommerceLoading(true);

    try {
      const query = new URLSearchParams();

      if (filters.experienceId) {
        query.set("experienceId", filters.experienceId);
      }
      if (filters.dateFrom) {
        query.set("dateFrom", filters.dateFrom);
      }
      if (filters.dateTo) {
        query.set("dateTo", filters.dateTo);
      }

      const result = await fetchJson<CommerceAnalyticsResponse>(
        `/api/creator/analytics/commerce?${query.toString()}`,
        { signal: request.signal },
      );
      if (!request.isCurrent()) return;
      setCommerce(result);
    } catch (loadError) {
      if (!request.isCurrent()) return;
      setCommerce(null);
      setCommerceError(
        getErrorMessage(loadError, "Failed to load product click analytics."),
      );
    } finally {
      if (request.isCurrent()) setCommerceLoading(false);
    }
  }, [filters, beginCommerce]);

  useEffect(() => {
    void loadCommerce();
  }, [loadCommerce]);

  /**
   * Attributed conversions & revenue. Unlike the click panel, this DOES
   * forward `experienceId` — the conversions route validates it against this
   * creator's own owned Experiences server-side (identical ownership check
   * to `/api/creator/analytics/commerce`) before applying it, so an id this
   * creator does not own is rejected rather than silently ignored or
   * silently widening the result.
   */
  const loadConversion = useCallback(async () => {
    const request = beginConversion();
    setConversionLoading(true);
    setConversionError(null);

    try {
      const query = new URLSearchParams();
      if (filters.experienceId) query.set("experienceId", filters.experienceId);
      if (filters.dateFrom) query.set("dateFrom", filters.dateFrom);
      if (filters.dateTo) query.set("dateTo", filters.dateTo);
      query.set("dateBasis", dateBasis);

      const result = await fetchJson<unknown>(
        `/api/creator/analytics/conversions?${query.toString()}`,
        { signal: request.signal },
      );
      if (!request.isCurrent()) return; // superseded by a newer request

      const parsed = parseCreatorConversionAnalytics(result);
      if (!parsed) {
        setConversion(null);
        setConversionError("Conversion analytics came back in an unexpected format.");
        return;
      }
      setConversion(parsed);
    } catch (loadError) {
      if (!request.isCurrent()) return;
      setConversion(null);
      setConversionError(
        getErrorMessage(loadError, "Failed to load conversion and order value analytics."),
      );
    } finally {
      if (request.isCurrent()) setConversionLoading(false);
    }
  }, [filters, dateBasis, beginConversion]);

  useEffect(() => {
    void loadConversion();
  }, [loadConversion]);

  return (
    <CreatorPageShell
      title="Creator Analytics"
      description="Track experience views, lesson starts and completions, and Q&A volume across your owned experiences."
    >
      <PageCard>
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-start">
            <label htmlFor="creator-analytics-experience" className="block space-y-1.5">
              <span className="flex h-4 items-center text-xs font-medium text-copy-70">Experience</span>
              <select
                id="creator-analytics-experience"
                value={filters.experienceId}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    experienceId: event.target.value,
                  }))
                }
                className="block h-9 w-full rounded-lg border border-edge/15 bg-inset/20 px-3 text-sm text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:w-[220px]"
              >
                <option value="">All experiences</option>
                {experienceOptions.map((experience) => (
                  <option key={experience.id} value={experience.id}>
                    {experience.title}
                  </option>
                ))}
              </select>
            </label>
            <div className="space-y-1.5">
              <span className="flex h-4 items-center text-xs font-medium text-copy-70">Period</span>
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
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:items-start lg:gap-3">
            <label htmlFor="creator-analytics-from" className="block space-y-1.5">
              <span className="flex h-4 items-center text-xs font-medium text-copy-70">From</span>
              <input
                id="creator-analytics-from"
                type="date"
                value={filters.dateFrom}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    dateFrom: event.target.value,
                  }))
                }
                className="block h-9 w-full rounded-lg border border-edge/15 bg-inset/20 px-3 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:w-[164px]"
              />
            </label>
            <label htmlFor="creator-analytics-to" className="block space-y-1.5">
              <span className="flex h-4 items-center text-xs font-medium text-copy-70">To</span>
              <input
                id="creator-analytics-to"
                type="date"
                value={filters.dateTo}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    dateTo: event.target.value,
                  }))
                }
                className="block h-9 w-full rounded-lg border border-edge/15 bg-inset/20 px-3 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:w-[164px]"
              />
            </label>
          </div>
        </div>
      </PageCard>

      <p className="text-xs text-copy-55">
        {parseReportMeta(data?.meta)
          ? describeReportScope(parseReportMeta(data?.meta)!)
          : "Experience metrics use UTC calendar days."}{" "}
        With no dates chosen, the last 30 days are shown. Your own activity is excluded.
      </p>

      {error ? (
        <PageCard>
          <div role="alert" className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="rounded-md border border-edge/20 px-3 py-1 text-sm text-ink"
            >
              Retry
            </button>
          </div>
        </PageCard>
      ) : !data ? (
        <PageCard>
          <p role="status" className="text-sm text-copy-65">Loading analytics...</p>
        </PageCard>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <MetricCard label="View events" value={data.totals.views} description="Page views, not unique visitors." />
            <MetricCard label="Lesson starts" value={data.totals.lessonStarts} />
            <MetricCard label="Earned lesson completions" value={data.totals.lessonsCompletedInPeriod}
              description="First credited completions in the selected period." />
            <MetricCard label="Video finishes" value={data.totals.videoFinishes ?? "—"}
              description="Player-reported finishes, including videos with unanswered checkpoints." />
            <MetricCard label="Questions" value={data.totals.questions} />
            <MetricCard label="Lessons currently complete" value={data.totals.lessonsCurrentlyComplete}
              description="Complete now, regardless of date." />
          </div>
          {data.totals.completionDateNotRecorded > 0 && (
            <p className="text-sm text-copy-65">
              {data.totals.completionDateNotRecorded} completed {data.totals.completionDateNotRecorded === 1 ? "lesson has" : "lessons have"} no recorded completion date and are excluded from dated totals.
            </p>
          )}

          <PageCard>
            <details open={experienceTableOpen} onToggle={(event) => setExperienceTableOpen(event.currentTarget.open)}>
            <summary className="cursor-pointer rounded-lg text-xl font-semibold focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">By experience</summary>
            <div className="mt-5 overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="text-copy-55">
                  <tr>
                    <th className="pb-3">Experience</th>
                    <th className="pb-3">View events</th>
                    <th className="pb-3">Starts</th>
                    <th className="pb-3">Earned completions</th>
                    <th className="pb-3">Video finishes</th>
                    <th className="pb-3">Questions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-edge/10">
                  {data.byExperience.map((row) => (
                    <tr key={row.id}>
                      <td className="py-3">
                        <div>
                          <p className="font-medium">{row.title}</p>
                          <p className="text-xs text-copy-45">/{row.slug}</p>
                        </div>
                      </td>
                      <td className="py-3">{row.views}</td>
                      <td className="py-3">{row.lessonStarts}</td>
                      <td className="py-3">{row.lessonCompletions}</td>
                      <td className="py-3">{row.videoFinishes ?? "—"}</td>
                      <td className="py-3">{row.questions}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </details>
          </PageCard>
        </>
      )}

      <FunnelStageCounts
        endpoint="/api/creator/analytics/funnel"
        filters={{ dateFrom: filters.dateFrom, dateTo: filters.dateTo, dateBasis, experienceId: filters.experienceId }}
      />

      <CommerceClickSection
        data={commerce}
        error={commerceError}
        isLoading={commerceLoading}
        onRetry={() => void loadCommerce()}
        detailsOpen={clickDetailsOpen}
        onDetailsOpenChange={setClickDetailsOpen}
      />

      <ConversionAnalyticsSection
        data={conversion}
        error={conversionError}
        isLoading={conversionLoading}
        onRetry={() => void loadConversion()}
        dateBasis={dateBasis}
        onDateBasisChange={setDateBasis}
      />
    </CreatorPageShell>
  );
}

/**
 * Outbound product clicks for the Experiences this creator owns.
 *
 * Every number below is a CLICK COUNT, because SQRATCH has no visibility past
 * the merchant handoff. The one-line note rendered at the bottom comes from the
 * API and is the single place that spells out what is not measured.
 */
function CommerceClickSection({
  data,
  error,
  isLoading,
  onRetry,
  detailsOpen,
  onDetailsOpenChange,
}: {
  data: CommerceAnalyticsResponse | null;
  error: string | null;
  isLoading: boolean;
  onRetry: () => void;
  detailsOpen: boolean;
  onDetailsOpenChange: (open: boolean) => void;
}) {
  if (error) {
    return (
      <PageCard>
        <h2 className="text-xl font-semibold">Product clicks</h2>
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-3">
          <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="rounded-md border border-edge/20 px-3 py-1 text-sm text-ink"
          >
            Retry
          </button>
        </div>
      </PageCard>
    );
  }

  if (isLoading || !data) {
    return (
      <PageCard>
        <h2 className="text-xl font-semibold">Product clicks</h2>
        <p className="mt-3 text-sm text-copy-65">
          Loading product click analytics...
        </p>
      </PageCard>
    );
  }

  const surfaceRows = (
    ["BRAND_STOREFRONT", "CAMPAIGN_PRODUCT", "LESSON", "UNKNOWN"] as const
  ).map((bucket) => ({
    bucket,
    label: SURFACE_LABELS[bucket] ?? bucket,
    clicks: data.surfaceBreakdown[bucket],
  }));

  const peakClicks = data.timeSeries.reduce(
    (peak, point) => Math.max(peak, point.clicks),
    0,
  );
  const peakPoint = data.timeSeries.find((point) => point.clicks === peakClicks);
  const chartedTotal = data.timeSeries.reduce((sum, point) => sum + point.clicks, 0);

  return (
    <>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        <MetricCard label="Total product clicks" value={data.totals.clicks} />
        <MetricCard
          label="Unique clicking sessions"
          value={data.totals.uniqueSessions.value}
          hint={data.totals.uniqueSessions.truncated ? "at least" : undefined}
        />
        <MetricCard
          label="Logged-in users who clicked"
          value={data.totals.uniqueUsers.value}
          hint={data.totals.uniqueUsers.truncated ? "at least" : undefined}
        />
        {/* "Entry" is how the visitor ARRIVED. It is never the campaign that
            authorized the product they clicked, so it is never labelled with a
            bare "Campaign". */}
        <MetricCard
          label="Campaign-entry clicks"
          value={data.totals.campaignEntryClicks}
        />
        <MetricCard
          label="Direct-entry clicks"
          value={data.totals.directEntryClicks}
        />
      </div>

      <PageCard>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xl font-semibold">Product clicks per day</h2>
        </div>
        <ReportScopeCaption meta={parseReportMeta(data.meta)} />

        {/* The timestamp sample is read OLDEST-FIRST, so truncation drops the
            LATEST days rather than thinning every day evenly. Saying only "at
            least" would let a creator read the trailing zeroes as a collapse in
            traffic, so the shape of the gap is named explicitly. */}
        {data.timeSeriesTruncated && (
          <p className="mt-3 text-xs text-amber-700 dark:text-amber-300">
            This series is incomplete: the click sample hit its ceiling, so only
            the earliest clicks in this range are charted. Later days can show 0
            here while still being counted in the total above.
          </p>
        )}

        {peakClicks === 0 ? (
          <p className="mt-4 text-sm text-copy-65">
            No product clicks recorded in this range.
          </p>
        ) : (
          <>
            <div className="mt-5 flex h-32 items-end gap-1 overflow-x-auto">
              {data.timeSeries.map((point) => (
                <div
                  key={point.date}
                  tabIndex={0}
                  role="img"
                  aria-label={`${point.date}: ${point.clicks} ${point.clicks === 1 ? "click" : "clicks"}`}
                  title={`${point.date}: ${point.clicks} clicks`}
                  className="flex h-full min-w-[6px] flex-1 flex-col justify-end rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  <div
                    className="rounded-t bg-glass-45"
                    style={{
                      height: `${Math.round((point.clicks / peakClicks) * 100)}%`,
                    }}
                  />
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs tabular-nums text-copy-70">
              Peak: {peakClicks} {peakClicks === 1 ? "click" : "clicks"} on {peakPoint?.date}. Charted total:{" "}
              {chartedTotal} {chartedTotal === 1 ? "click" : "clicks"} across {data.timeSeries.length}{" "}
              {data.timeSeries.length === 1 ? "day" : "days"}.
            </p>
          </>
        )}
      </PageCard>

      <details open={detailsOpen} onToggle={(event) => onDetailsOpenChange(event.currentTarget.open)} className="rounded-2xl border border-edge/10 p-4">
        <summary className="cursor-pointer rounded-lg font-semibold focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
          Click breakdowns and top content
        </summary>
        <div className="mt-4 space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <PageCard>
          <h2 className="text-xl font-semibold">Clicks by surface</h2>
          <p className="mt-1 text-xs text-copy-45">
            &quot;Unknown&quot; covers clicks recorded before the surface was
            captured; it is never guessed.
          </p>
          <ul className="mt-4 space-y-2 text-sm">
            {surfaceRows.map((row) => (
              <li key={row.bucket} className="flex justify-between gap-4">
                <span className="text-copy-70">{row.label}</span>
                <span className="font-medium">{row.clicks}</span>
              </li>
            ))}
          </ul>
        </PageCard>

        <PageCard>
          <h2 className="text-xl font-semibold">Clicks by provider</h2>
          {data.providerBreakdown.length === 0 ? (
            <p className="mt-4 text-sm text-copy-65">No clicks in this range.</p>
          ) : (
            <ul className="mt-4 space-y-2 text-sm">
              {data.providerBreakdown.map((row) => (
                <li key={row.provider} className="flex justify-between gap-4">
                  <span className="text-copy-70">{row.provider}</span>
                  <span className="font-medium">{row.clicks}</span>
                </li>
              ))}
            </ul>
          )}
        </PageCard>
      </div>

      <ClickRankCard
        title="Top products by clicks"
        rows={data.topProducts.map((row) => ({
          id: row.id,
          label: row.name,
          clicks: row.clicks,
        }))}
      />

      <ClickRankCard
        title="Top lessons by clicks"
        rows={data.topLessons.map((row) => ({
          id: row.id,
          label: row.title,
          clicks: row.clicks,
        }))}
      />

      {data.topExperiences && (
        <ClickRankCard
          title="Clicks by experience"
          rows={data.topExperiences.map((row) => ({
            id: row.id,
            label: row.title,
            clicks: row.clicks,
          }))}
        />
      )}

        </div>
      </details>

      <PageCard>
        <p className="text-xs text-copy-45">{data.note}</p>
      </PageCard>
    </>
  );
}

/**
 * Attributed conversions & revenue — PHASE 24.
 *
 * A separate measurement from product clicks above, for the same reason the
 * Brand-side sibling section names explicitly: a click is evidence a visitor
 * was sent to a merchant page, while every figure below requires a
 * persisted `CommerceOrder` with EXACT SQRATCH attribution. Click analytics
 * are scoped by CLICK time and conversion analytics by ORDER time, so no
 * "attributed orders / clicks" conversion-rate percentage is computed or
 * shown anywhere in this file — dividing the two would put an invalid
 * denominator behind an attractive-looking number.
 *
 * PRIVACY BOUNDARY (see the conversions route's own header): no campaign id
 * or name of any kind is ever rendered here — a creator's Experience can be
 * commerce-sponsored, and the sponsoring brand's campaigns are the brand's
 * private inventory, not the creator's. The server-side breakdown is always
 * empty for both campaign dimensions, and this component has no UI section
 * for them at all, so an empty array can never be mistaken for "0 campaign
 * performance."
 *
 * "Orders ingested" is deliberately NOT shown as its own card: the
 * conversions route only ever selects orders already scoped to THIS
 * creator's own attribution (`attribution.creatorProfileId`), so every
 * order in scope is already attributed by construction — the two counts are
 * always equal, and showing both would misleadingly imply the creator can
 * see a merchant's full, unattributed order volume.
 */
const CREATOR_CONVERSION_COUNT_CARDS: Array<{
  key:
    | "attributedOrders"
    | "currentlyNetPositivePaidOrders"
    | "pendingOrAuthorizedOrders"
    | "partiallyRefundedOrders"
    | "fullyRefundedOrders";
  label: string;
  subtext: string;
}> = [
  {
    key: "attributedOrders",
    label: "Attributed orders",
    subtext: "Orders matched to an exact SQRATCH commerce click you drove.",
  },
  {
    key: "currentlyNetPositivePaidOrders",
    label: "Current paid conversions",
    subtext:
      "Attributed orders that currently retain a positive net order value. Evidence of attribution, not a claim that you caused the sale.",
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
  isLoading,
  onRetry,
  dateBasis,
  onDateBasisChange,
}: {
  data: CreatorConversionAnalytics | null;
  error: string | null;
  isLoading: boolean;
  onRetry: () => void;
  dateBasis: OrderDateBasis;
  onDateBasisChange: (next: OrderDateBasis) => void;
}) {
  if (error) {
    return (
      <PageCard>
        <h2 className="text-xl font-semibold">{CONVERSION_SECTION_TITLE}</h2>
        <DateBasisSelect value={dateBasis} onChange={onDateBasisChange} />
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-3">
          <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="rounded-md border border-edge/20 px-3 py-1 text-sm text-ink"
          >
            Retry
          </button>
        </div>
      </PageCard>
    );
  }

  if (isLoading || !data) {
    return (
      <PageCard>
        <h2 className="text-xl font-semibold">{CONVERSION_SECTION_TITLE}</h2>
        <DateBasisSelect value={dateBasis} onChange={onDateBasisChange} />
        <p className="mt-3 text-sm text-copy-65">Loading conversion analytics...</p>
      </PageCard>
    );
  }

  const noOrders = data.attributedOrders === 0;

  return (
    <>
      <PageCard>
        <h2 className="text-xl font-semibold">{CONVERSION_SECTION_TITLE}</h2>
        <p className="mt-2 text-sm text-copy-65">
          Orders and order value, counted as attributed only when SQRATCH has exact
          attribution evidence linking an order to your click.
        </p>
        <ReportScopeCaption meta={data.meta} />
        <AttributionNote />
        <DateBasisSelect value={dateBasis} onChange={onDateBasisChange} />
        <DateBasisNotes basis={data.dateBasis} fallbackOrderCount={data.fallbackOrderCount} />
      </PageCard>

      {noOrders ? (
        <PageCard>
          <p className="text-sm text-copy-65">
            No attributed orders in this range. This can also mean orders exist for
            the merchant but none have exact SQRATCH attribution yet.
          </p>
        </PageCard>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {CREATOR_CONVERSION_COUNT_CARDS.map((card) => (
              <ConversionMetricCard
                key={card.key}
                label={card.label}
                subtext={card.subtext}
                value={data[card.key]}
              />
            ))}
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <MoneyRowsCard {...ORDER_VALUE_LABELS.attributedOrderValue} rows={data.attributedOrderValueByCurrency} />
            <MoneyRowsCard {...ORDER_VALUE_LABELS.refunded} rows={data.refundedAttributedValueByCurrency} />
            <MoneyRowsCard {...ORDER_VALUE_LABELS.currentNet} rows={data.currentNetAttributedOrderValueByCurrency} />
          </div>

          <FinancialStatusBreakdown
            rows={data.financialStatusBreakdown}
            cancelledOrders={data.cancelledAttributedOrders}
          />

          <CreatorConversionTrendSection trend={data.dailyTrend} />

          <div className="grid gap-4 lg:grid-cols-2">
            <PageCard>
              <h3 className="text-lg font-semibold">By provider</h3>
              <ProviderBreakdownTable
                rows={data.attributedOrdersByProvider}
                emptyLabel="No attributed orders in this range."
              />
            </PageCard>

            {!data.filters.experienceId && (
              <PageCard>
                <h3 className="text-lg font-semibold">By Experience</h3>
                <NamedBreakdownTable
                  columnLabel="Experience"
                  rows={data.attributedOrdersByExperience}
                  emptyLabel="No attributed orders in this range."
                />
              </PageCard>
            )}
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <PageCard>
              <h3 className="text-lg font-semibold">By Lesson</h3>
              <NamedBreakdownTable
                columnLabel="Lesson"
                rows={data.attributedOrdersByLesson}
                emptyLabel="No attributed orders in this range."
              />
            </PageCard>

            <PageCard>
              <h3 className="text-lg font-semibold">By promoted product</h3>
              <NamedBreakdownTable
                columnLabel="Product"
                rows={data.attributedOrdersByProduct}
                emptyLabel="No attributed orders in this range."
              />
            </PageCard>
          </div>
        </>
      )}
    </>
  );
}

/**
 * PHASE D — the creator's daily conversion/revenue trend.
 *
 * Reuses the provider-neutral aggregation the Brand side uses, and inherits
 * the creator route's OWN disclosure boundary rather than relaxing it: the
 * server never selects a campaign id or a whole-order line item for a
 * creator, so nothing campaign-shaped or basket-shaped can reach this
 * component to be rendered. Only the creator's OWN attributed conversions
 * are ever in scope (`attribution.creatorProfileId`), and the Experience
 * filter is ownership-checked SERVER-SIDE.
 *
 * Currency separation and the UTC-day convention are identical to the Brand
 * side — currencies are never combined.
 */
function CreatorConversionTrendSection({ trend }: { trend: ConversionDailyPoint[] }) {
  if (trend.length === 0) return null;

  const currencies = currenciesInTrend(trend);
  const peakOrders = trend.reduce((peak, point) => Math.max(peak, point.attributedOrders), 0);
  if (peakOrders === 0) return null;

  return (
    <>
      <PageCard>
        <h2 className="text-xl font-semibold">Attributed conversions per day</h2>
        <p className="mt-1 text-xs text-copy-45">
          UTC days. Every day in the range is shown, including days with no attributed orders.
        </p>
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
                          width: `${Math.round((point.attributedOrders / peakOrders) * 100)}%`,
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
      </PageCard>

      {currencies.map((currencyCode) => (
        <CreatorTrendCurrencyTable key={currencyCode} currencyCode={currencyCode} trend={trend} />
      ))}
    </>
  );
}

/** One currency's daily revenue. See the Brand-side sibling — identical contract. */
function CreatorTrendCurrencyTable({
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
  if (daysWithActivity.length === 0) return null;

  return (
    <PageCard>
      <h2 className="text-xl font-semibold">
        {currencyCode === "UNKNOWN"
          ? "Order value per day — unknown currency"
          : `Order value per day — ${currencyCode}`}
      </h2>
      <p className="mt-1 text-xs text-copy-45">
        Shown separately per currency. Amounts in different currencies are never added together.
      </p>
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

/** See the Brand-side sibling of the same name — identical rendering contract. */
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

function ClickRankCard({
  title,
  rows,
}: {
  title: string;
  rows: Array<{ id: string; label: string | null; clicks: number }>;
}) {
  return (
    <PageCard>
      <h2 className="text-xl font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-copy-65">No clicks in this range.</p>
      ) : (
        <div className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[480px] text-left text-sm">
            <thead className="text-copy-55">
              <tr>
                <th className="pb-3">Name</th>
                <th className="pb-3">Clicks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-edge/10">
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="py-3">{row.label ?? "Unavailable"}</td>
                  <td className="py-3">{row.clicks}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </PageCard>
  );
}

function MetricCard({
  label,
  value,
  hint,
  description,
}: {
  label: string;
  value: number | string;
  /** One line stating exactly what is counted, shown under the number. */
  description?: string;
  /**
   * Optional qualifier rendered before the number. Used for bounded counts,
   * where the value is a LOWER bound ("at least 100000") because the distinct
   * sample hit its ceiling and must not be shown as an exact figure.
   */
  hint?: string;
}) {
  return (
    <PageCard>
      <p className="text-sm text-copy-55">{label}</p>
      <p className="mt-2 text-4xl font-semibold">
        {hint && <span className="mr-1 text-base text-copy-55">{hint}</span>}
        {value}
      </p>
      {description && <p className="mt-2 text-xs text-copy-45">{description}</p>}
    </PageCard>
  );
}
