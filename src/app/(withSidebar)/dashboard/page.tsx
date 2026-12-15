"use client";

import React, { useEffect, useState, useCallback, useMemo, useRef } from "react";
import axios from "axios";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { learnerHomeSections } from "@/lib/learner-home-view";
import { formatDuration } from "@/lib/format-duration";
import { useLatestRequest } from "@/hooks/use-latest-request";
import { BrandSelector } from "@/components/brand/brand-selector";
import {
  expectedBrandHeaders,
  isBrandContextMismatch,
  readSummaryBrand,
  reconcileSummaryBrand,
} from "@/lib/dashboard-brand-view";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import Papa from "papaparse";
import {
  describeConnectionStatus,
  type StatusConnectionState,
  type StatusProvider,
} from "@/lib/commerce/connection-status-view";

// --------------------
// Types (existing + new)
// --------------------
type Role = "ADMIN" | "BRAND_ADMIN" | "CREATOR" | "USER";

type CampaignStats = {
  campaignId: string;
  campaignName: string;
  totalQRCodes: number;
  redeemedCount: number;
  stoppedCount?: number;
};

type DashboardStats = {
  totalRedemptions: number;
  activeCampaigns: number;
  campaignStats: CampaignStats[];
};

type CommerceCard = {
  provider: StatusProvider;
  status: StatusConnectionState;
  lastCompletedSyncAt: string | null;
  syncHistory: "available" | "unavailable";
  lastAttempt: { status: string; stale?: boolean } | null;
};

type DashboardSummary = {
  role: Role;
  user: { name: string | null; email: string | null };
  cards: Record<string, string | number | null>;
  recentActivity?: Array<{ label: string; detail?: string; at?: string; href?: string }>;
  resume?: {
    experienceTitle: string;
    lessonTitle: string;
    lastPositionSeconds: number;
    href: string;
  } | null;
  unlockedExperiences?: Array<{
    slug: string;
    title: string;
    coverImageUrl: string | null;
    creatorName: string | null;
    href: string;
  }>;
  unlockedExperiencesTotal?: number;
  rewards?: { spendablePoints: number; href: string };
};

type StatsPeriod = "all" | "month";

const STATS_PERIODS: Array<{ value: StatsPeriod; label: string }> = [
  { value: "all", label: "All time" },
  { value: "month", label: "Current month" },
];

// --------------------
// Existing UI helpers (unchanged)
// --------------------
function GradientStatCard({
  colorVar,
  children,
  className = "",
}: {
  colorVar: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={[
        "relative rounded-3xl p-[1.25px]",
        "bg-border dark:bg-[linear-gradient(135deg,rgba(255,255,255,0.28)_0%,rgba(255,255,255,0.10)_28%,rgba(0,0,0,0.55)_100%)]",
        "shadow-[0_8px_28px_rgba(72,57,34,0.06)] dark:shadow-[0_26px_80px_rgba(0,0,0,0.45)]",
        className,
      ].join(" ")}
    >
      <div
        className={[
          "relative overflow-hidden rounded-[22px]",
          "shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]",
        ].join(" ")}
        style={{ backgroundColor: colorVar }}
      >
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(120%_140%_at_0%_0%,rgba(255,255,255,0.42)_0%,rgba(255,255,255,0.18)_30%,rgba(255,255,255,0.00)_60%)]" />
        <div className="pointer-events-none hidden dark:block absolute inset-0 bg-[radial-gradient(120%_140%_at_100%_100%,rgba(0,0,0,0.74)_0%,rgba(0,0,0,0.40)_36%,rgba(0,0,0,0.00)_70%)]" />
        <div className="pointer-events-none hidden dark:block absolute inset-0 bg-[linear-gradient(135deg,rgba(255,255,255,0.05)_0%,rgba(0,0,0,0.00)_42%,rgba(0,0,0,0.22)_100%)]" />
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(80%_80%_at_50%_20%,rgba(255,255,255,0.08)_0%,rgba(255,255,255,0.00)_60%)]" />

        <div className="relative z-10">{children}</div>
      </div>
    </div>
  );
}

function StatCard({
  title,
  value,
  colorVar,
}: {
  title: string;
  value: number;
  colorVar: string;
}) {
  return (
    <GradientStatCard colorVar={colorVar}>
      <div className="p-6 text-ink">
        <div className="text-[15px] font-semibold text-copy-90">{title}</div>
        <div className="mt-4 text-5xl font-bold tracking-tight">{value}</div>
      </div>
    </GradientStatCard>
  );
}

function CampaignCard({
  c,
  colorVar = "var(--card-colour-3)",
}: {
  c: CampaignStats;
  colorVar?: string;
}) {
  return (
    <GradientStatCard colorVar={colorVar} className="min-h-35">
      <div className="p-6 text-ink">
        <div className="text-[15px] font-semibold text-copy-95">
          {c.campaignName}
        </div>

        <div className="mt-5 space-y-1 text-sm text-copy-85">
          <div>
            <span className="text-copy-70">Total QR Codes:</span>{" "}
            <span className="font-medium text-copy-95">{c.totalQRCodes}</span>
          </div>
          <div>
            <span className="text-copy-70">Redeemed:</span>{" "}
            <span className="font-medium text-copy-95">{c.redeemedCount}</span>
          </div>
          {(c.stoppedCount ?? 0) > 0 ? (
            <div>
              <span className="text-copy-70">Stopped (not redeemable):</span>{" "}
              <span className="font-medium text-copy-95">{c.stoppedCount}</span>
            </div>
          ) : null}
        </div>
      </div>
    </GradientStatCard>
  );
}

// --------------------
// NEW: small reusable card
// --------------------
function SimpleOverviewCard({
  title,
  value,
  hint,
  href,
}: {
  title: string;
  value: React.ReactNode;
  hint?: string;
  href?: string;
}) {
  const textValue = typeof value === "string" ? value : null;
  const isLongText = textValue ? textValue.length > 10 : false;
  const valueClassName = textValue
    ? `mt-3 ${isLongText ? "text-base tracking-wide" : "text-xl"} font-semibold leading-snug text-ink break-words`
    : "mt-3 text-3xl font-bold tracking-tight text-ink";

  const card = (
    <Card className="rounded-2xl border border-edge/10 bg-glass-5 backdrop-blur-xl shadow-[0_8px_28px_rgba(72,57,34,0.06)] dark:shadow-[0_20px_70px_rgba(0,0,0,0.35)]">
      <CardContent className="p-6">
        <div className="text-sm font-semibold text-copy-75">{title}</div>
        <div className={valueClassName}>{value}</div>
        {hint ? <div className="mt-2 text-xs text-copy-55">{hint}</div> : null}
      </CardContent>
    </Card>
  );

  if (!href) return card;

  return (
    <Link href={href} className="block rounded-2xl transition-opacity hover:opacity-90">
      {card}
    </Link>
  );
}

export default function DashboardPage() {
  const { data: session, status } = useSession();
  const router = useRouter();

  // Existing ADMIN stats
  const [currentMonthStats, setCurrentMonthStats] =
    useState<DashboardStats | null>(null);
  const [allTimeStats, setAllTimeStats] = useState<DashboardStats | null>(null);

  // NEW: unified summary
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [activeBrandRequired, setActiveBrandRequired] = useState(false);
  // Full unlocked-experience list, loaded on demand by the "View all" control.
  const [allExperiences, setAllExperiences] = useState<
    NonNullable<DashboardSummary["unlockedExperiences"]> | null
  >(null);
  const [allExperiencesLoading, setAllExperiencesLoading] = useState(false);
  const [allExperiencesError, setAllExperiencesError] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [campaignPeriod, setCampaignPeriod] = useState<StatsPeriod>("all");
  const beginStatsRequest = useLatestRequest();
  const beginSummaryRequest = useLatestRequest();
  const pendingRefreshes = useRef(0);
  // The brand the numbers on screen were computed for (Brand Admin only).
  const displayedBrandIdRef = useRef<string | null>(null);

  const role = session?.user?.role as Role | undefined;

  const fetchStats = useCallback(async () => {
    // A newer request aborts this one, so a slow older response never overwrites newer data.
    const request = beginStatsRequest();
    try {
      const currentMonthRes = await axios.get<{ data: DashboardStats }>(
        "/api/dashboard-stats?scope=current-month",
        { signal: request.signal },
      );
      const allTimeRes = await axios.get<{ data: DashboardStats }>(
        "/api/dashboard-stats?scope=all",
        { signal: request.signal },
      );
      if (!request.isCurrent()) return;

      setCurrentMonthStats(currentMonthRes.data.data);
      setAllTimeStats(allTimeRes.data.data);
    } catch (err) {
      if (axios.isCancel(err) || !request.isCurrent()) return;
      console.error("Failed to load dashboard stats", err);
      setErrorMsg("Failed to load admin analytics cards.");
    }
  }, [beginStatsRequest]);

  const fetchSummary = useCallback(async () => {
    const request = beginSummaryRequest();
    try {
      const res = await axios.get<{ data: DashboardSummary }>(
        "/api/me/dashboard-summary",
        { signal: request.signal, headers: expectedBrandHeaders(displayedBrandIdRef.current) },
      );
      if (!request.isCurrent()) return;
      const incoming = res.data.data;
      const incomingBrand = readSummaryBrand(incoming);
      if (
        reconcileSummaryBrand(displayedBrandIdRef.current, incomingBrand?.id ?? null) === "switched"
      ) {
        // The summary is replaced whole, never merged: nothing from the previous brand survives.
        setErrorMsg(null);
      }
      displayedBrandIdRef.current = incomingBrand?.id ?? null;
      setActiveBrandRequired(false);
      setSummary(incoming);
      setAllExperiences(null);
    } catch (err) {
      if (axios.isCancel(err) || !request.isCurrent()) return;
      const responseData = axios.isAxiosError(err)
        ? (err.response?.data as { code?: string } | undefined)
        : undefined;
      if (
        axios.isAxiosError(err) &&
        isBrandContextMismatch(err.response?.status, responseData)
      ) {
        // The active brand changed (for example in another tab): show a loading state, never
        // the previous brand's numbers, then load the summary for the brand that is now active.
        displayedBrandIdRef.current = null;
        setSummary(null);
        setLoading(true);
        try {
          await fetchSummary();
        } finally {
          setLoading(false);
        }
        return;
      }
      if (
        axios.isAxiosError(err) &&
        err.response?.status === 409 &&
        responseData?.code === "ACTIVE_BRAND_REQUIRED"
      ) {
        displayedBrandIdRef.current = null;
        setSummary(null);
        setActiveBrandRequired(true);
        return;
      }
      console.error("Failed to load dashboard summary", err);
      setErrorMsg("Failed to load dashboard summary.");
    }
  }, [beginSummaryRequest]);

  // Re-fetch without blanking the page: existing content stays visible while "Refreshing…" shows.
  const refresh = useCallback(async () => {
    pendingRefreshes.current += 1;
    setRefreshing(true);
    setErrorMsg(null);
    try {
      await Promise.allSettled(
        role === "ADMIN" ? [fetchStats(), fetchSummary()] : [fetchSummary()],
      );
    } finally {
      pendingRefreshes.current -= 1;
      if (pendingRefreshes.current === 0) setRefreshing(false);
    }
  }, [role, fetchStats, fetchSummary]);

  const loadAllExperiences = useCallback(async () => {
    setAllExperiencesLoading(true);
    setAllExperiencesError(null);
    try {
      const res = await axios.get<{ data: { unlockedExperiences: NonNullable<DashboardSummary["unlockedExperiences"]> } }>(
        "/api/me/dashboard-summary?unlocked=all",
      );
      setAllExperiences(res.data.data.unlockedExperiences);
    } catch (err) {
      console.error("Failed to load all unlocked experiences", err);
      setAllExperiencesError("Could not load all experiences. Try again.");
    } finally {
      setAllExperiencesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (status === "loading") return;
    if (!session) {
      router.push("/login");
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    setActiveBrandRequired(false);

    // What we load depends on role
    const jobs: Array<Promise<void>> = [];

    // Always load summary for unified cards (all roles)
    jobs.push(fetchSummary());

    // Keep the existing ADMIN analytics behavior.
    if (role === "ADMIN") {
      jobs.push(fetchStats());
    }

    // A superseded run (effect re-ran) must not end the loading state early.
    let active = true;
    Promise.allSettled(jobs).finally(() => {
      if (active) setLoading(false);
    });

    // Keep your refresh for ADMIN stats only. Overlapping requests are cancelled by the
    // latest-request guards, so a slow response can never overwrite newer data.
    const iv =
      role === "ADMIN"
        ? setInterval(() => {
            void fetchStats();
            void fetchSummary();
          }, 45_000)
        : null;
    return () => {
      active = false;
      if (iv) clearInterval(iv);
    };
  }, [status, session, router, role, fetchStats, fetchSummary]);

  const handleExport = () => {
    if (!allTimeStats || !currentMonthStats) return;

    const csvData: Array<Record<string, string | number>> = [];

    allTimeStats.campaignStats.forEach((c) => {
      csvData.push({
        Timeframe: "All Time",
        Campaign: c.campaignName,
        TotalQRCodes: c.totalQRCodes,
        Redeemed: c.redeemedCount,
        Stopped: c.stoppedCount ?? 0,
      });
    });

    currentMonthStats.campaignStats.forEach((c) => {
      csvData.push({
        Timeframe: "Current Month",
        Campaign: c.campaignName,
        TotalQRCodes: c.totalQRCodes,
        Redeemed: c.redeemedCount,
        Stopped: c.stoppedCount ?? 0,
      });
    });

    const csv = Papa.unparse(csvData);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "campaign_dashboard_report.csv";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const summaryCards = useMemo(() => summary?.cards ?? {}, [summary]);
  const learner = learnerHomeSections({
    hasResume: Boolean(summary?.resume),
    unlockedExperienceCount: summary?.unlockedExperiencesTotal ?? summary?.unlockedExperiences?.length ?? 0,
    recentActivityCount: summary?.recentActivity?.length ?? 0,
  });
  // `commerce` rides inside `cards` in the payload but is an object, not a scalar.
  const commerceCard = useMemo(
    () => (summary?.cards as { commerce?: CommerceCard | null } | undefined)?.commerce ?? null,
    [summary],
  );
  const storeView = useMemo(
    () =>
      describeConnectionStatus({
        load: "ok",
        provider: commerceCard?.provider ?? null,
        status: commerceCard?.status ?? null,
        lastCompletedSyncAt: commerceCard?.lastCompletedSyncAt ?? null,
        syncHistory: commerceCard?.syncHistory,
        lastAttempt: commerceCard?.lastAttempt ?? null,
      }),
    [commerceCard],
  );

  // Only the very first load blanks the page; later loads keep existing content visible.
  // An admin renders from the stats, everyone else from the summary: wait for the one that matters.
  if (loading && !(role === "ADMIN" ? allTimeStats && currentMonthStats : summary)) {
    return (
      <div className="flex items-center justify-center min-h-screen text-copy-80">
        <p>Loading dashboard...</p>
      </div>
    );
  }

  if (!session || !role) {
    return (
      <div className="flex items-center justify-center min-h-screen text-copy-80">
        <p>Unauthorized</p>
      </div>
    );
  }

  if (role === "BRAND_ADMIN" && activeBrandRequired) {
    return (
      <div className="flex min-h-screen items-center justify-center px-6 text-ink">
        <Card className="w-full max-w-lg rounded-3xl border border-edge/10 bg-glass-5 backdrop-blur-xl">
          <CardContent className="space-y-5 p-8 text-center">
            <h1 className="text-2xl font-semibold">Select an active brand</h1>
            <div className="text-left">
              <BrandSelector />
            </div>
            <p className="text-sm leading-6 text-copy-65">
              Choose which brand you want to manage before loading brand dashboard data.
            </p>
            <Button
              type="button"
              onClick={() => router.push("/dashboard/brand/profile")}
              className="rounded-full bg-primary text-primary-foreground hover:bg-primary/90"
            >
              Choose brand
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // --------------------
  // ADMIN: keep your existing cards, add unified cards below them
  // --------------------
  if (role === "ADMIN" && currentMonthStats && allTimeStats) {
    const visibleCampaigns = (
      campaignPeriod === "all" ? allTimeStats : currentMonthStats
    ).campaignStats;
    return (
      <div className="min-h-screen p-8 space-y-10 text-ink">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-semibold">Admin Dashboard</h1>
          <div className="flex items-center gap-3">
            {refreshing ? (
              <span role="status" className="text-sm text-copy-65">
                Refreshing…
              </span>
            ) : null}
            <Button
              onClick={() => void refresh()}
              disabled={refreshing}
              className="bg-[#3E93DE] text-white"
            >
              {refreshing ? "Refreshing…" : "Refresh"}
            </Button>
            <Button
              className="bg-[--card-colour-1] text-ink"
              onClick={handleExport}
            >
              Export Reports
            </Button>
          </div>
        </div>

        {errorMsg ? (
          <div className="text-sm text-red-700 dark:text-red-300">{errorMsg}</div>
        ) : null}

        {/* Role overview leads the page */}
        {summary ? (
          <section className="pt-2">
            <h2 className="text-2xl font-semibold mb-4">Overview</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
              <SimpleOverviewCard
                title="Approvals Pending"
                value={summaryCards.approvalsPending ?? 0}
                href="/dashboard/admin/approvals"
              />
              <SimpleOverviewCard
                title="Total Brands"
                value={summaryCards.totalBrands ?? 0}
              />
              <SimpleOverviewCard
                title="Total Campaigns"
                value={summaryCards.totalCampaigns ?? 0}
              />
              <SimpleOverviewCard
                title="Scans in the last 7 days"
                value={summaryCards.recentScans ?? 0}
              />
            </div>
          </section>
        ) : null}

        {/* All-Time Section */}
        <section>
          <h2 className="text-2xl font-semibold mb-4">All Time Stats</h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            <StatCard
              title="Total Redemptions"
              value={allTimeStats.totalRedemptions}
              colorVar="var(--card-colour-1)"
            />
            <StatCard
              title="Active Campaigns"
              value={allTimeStats.activeCampaigns}
              colorVar="var(--card-colour-4)"
            />
          </div>
        </section>

        {/* Current Month Section */}
        <section>
          <h2 className="text-2xl font-semibold mb-4">Current Month Stats</h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            <StatCard
              title="Total Redemptions"
              value={currentMonthStats.totalRedemptions}
              colorVar="var(--card-colour-2)"
            />
            <StatCard
              title="Active Campaigns"
              value={currentMonthStats.activeCampaigns}
              colorVar="var(--card-colour-4)"
            />
          </div>
        </section>

        {/* One campaign list; the period control picks which scope it shows */}
        <section>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-2xl font-semibold">
              Campaign breakdown{" "}
              <span className="text-base font-normal text-copy-65">
                ({campaignPeriod === "all" ? "All time" : "Current month"})
              </span>
            </h2>
            <div role="group" aria-label="Campaign breakdown period" className="flex flex-wrap gap-2">
              {STATS_PERIODS.map((option) => {
                const selected = campaignPeriod === option.value;
                return (
                  <Button
                    key={option.value}
                    type="button"
                    variant={selected ? "default" : "outline"}
                    aria-pressed={selected}
                    onClick={() => setCampaignPeriod(option.value)}
                    className={
                      selected
                        ? "h-9 rounded-full px-4"
                        : "h-9 rounded-full border-edge/15 bg-inset/20 px-4 text-ink hover:bg-glass-10"
                    }
                  >
                    {option.label}
                  </Button>
                );
              })}
            </div>
          </div>
          {visibleCampaigns.length === 0 ? (
            <p className="text-sm text-copy-65">No campaigns to show for this period.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
              {visibleCampaigns.map((c) => (
                <CampaignCard
                  key={`${campaignPeriod}-${c.campaignId}`}
                  c={c}
                  colorVar="var(--card-colour-3)"
                />
              ))}
            </div>
          )}
        </section>
      </div>
    );
  }

  // --------------------
  // BRAND_ADMIN / CREATOR / USER unified pages
  // --------------------
  if (summary) {
    const summaryBrand = summary.role === "BRAND_ADMIN" ? readSummaryBrand(summary) : null;
    return (
      <div className="min-h-screen p-8 space-y-8 text-ink">
        {summary.role === "BRAND_ADMIN" ? (
          // Keyed by the brand on screen, so the selector re-reads the active brand whenever it changes.
          <BrandSelector key={summaryBrand?.id ?? "no-brand"} />
        ) : null}
        <div className="flex items-center justify-between">
          <div className="min-w-0 space-y-1">
            <h1 className="text-3xl font-semibold">Dashboard</h1>
            {summaryBrand?.name ? (
              <p className="break-words text-sm text-copy-65">
                Showing {summaryBrand.name}
              </p>
            ) : null}
          </div>
          <div className="flex items-center gap-3">
            {refreshing ? (
              <span role="status" className="text-sm text-copy-65">
                Refreshing…
              </span>
            ) : null}
            <Button
              onClick={() => void refresh()}
              disabled={refreshing}
              className="bg-[#3E93DE] text-white"
            >
              {refreshing ? "Refreshing…" : "Refresh"}
            </Button>
          </div>
        </div>

        {errorMsg ? (
          <div className="text-sm text-red-700 dark:text-red-300">{errorMsg}</div>
        ) : null}

        {/* Role-based overview cards */}
        {summary.role === "BRAND_ADMIN" ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <SimpleOverviewCard
              title="Campaigns"
              value={summaryCards.campaignsCount ?? 0}
            />
            <SimpleOverviewCard
              title="QR Batches"
              value={summaryCards.qrBatchCount ?? 0}
            />
            <SimpleOverviewCard
              title="Store"
              value={storeView.label}
              hint={[storeView.headline, storeView.detail].filter(Boolean).join(". ")}
              href={
                storeView.action?.kind === "reconnect" || storeView.action?.kind === "connect"
                  ? storeView.action.href
                  : "/dashboard/brand/products"
              }
            />
            <SimpleOverviewCard
              title="Scans in the last 7 days"
              value={summaryCards.recentScans ?? 0}
            />
          </div>
        ) : null}

        {summary.role === "CREATOR" ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
            <SimpleOverviewCard
              title="Experiences"
              value={summaryCards.experiencesCount ?? 0}
            />
            <SimpleOverviewCard
              title="Drafts"
              value={summaryCards.draftsCount ?? 0}
              href="/dashboard/creator/experiences"
            />
            <SimpleOverviewCard
              title="Drafts with campaigns"
              value={summaryCards.draftsWithCampaignsCount ?? 0}
              href="/dashboard/creator/experiences"
            />
            <SimpleOverviewCard
              title="Unanswered Q&A"
              value={summaryCards.unansweredQACount ?? 0}
              href="/dashboard/creator/qa"
            />
            <SimpleOverviewCard
              title="All-time views"
              value={summaryCards.views ?? 0}
              hint="Includes your own visits. Analytics shows the last 30 days without them."
            />
          </div>
        ) : null}

        {summary.role === "USER" ? (
          <>
            {summary.resume ? (
              <Card className="rounded-2xl border border-edge/10 bg-glass-5 backdrop-blur-xl">
                <CardContent className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="text-sm font-semibold text-copy-75">Continue watching</div>
                    <div className="mt-1 text-lg font-medium text-ink">{summary.resume.lessonTitle}</div>
                    <div className="text-sm text-copy-60">
                      {summary.resume.experienceTitle} · resumes at {formatDuration(summary.resume.lastPositionSeconds)}
                    </div>
                  </div>
                  <Button asChild className="rounded-full">
                    <Link href={summary.resume.href}>Resume</Link>
                  </Button>
                </CardContent>
              </Card>
            ) : null}

            {learner.showFirstVisit ? (
              <Card className="rounded-2xl border border-edge/10 bg-glass-5 backdrop-blur-xl">
                <CardContent className="space-y-2 p-6">
                  <div className="text-lg font-medium text-ink">Scan a SQRATCH sticker to unlock an experience</div>
                  <p className="text-sm text-copy-60">
                    Public courses are open to everyone; a sticker unlocks the full experience and earns points.
                  </p>
                  <p className="text-sm text-copy-60">
                    Already used a code? Sign in with the account that scanned it, or{" "}
                    <Link href="/support" className="underline underline-offset-4">
                      get help
                    </Link>
                    .
                  </p>
                </CardContent>
              </Card>
            ) : null}

            <Link
              href={summary.rewards?.href ?? "/dashboard/points"}
              className="inline-flex items-center gap-2 rounded-full border border-edge/10 bg-glass-5 px-4 py-2 text-sm text-copy-75 hover:bg-glass-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-edge/40"
            >
              <span className="font-medium tabular-nums text-ink">{summary.rewards?.spendablePoints ?? 0} points</span>
              <span aria-hidden="true">&middot;</span>
              <span>View rewards</span>
            </Link>

            {learner.showExperiences ? (
            <Card className="rounded-2xl border border-edge/10 bg-glass-5 backdrop-blur-xl">
              <CardContent className="p-6">
                <div className="text-sm font-semibold text-copy-75">Your experiences</div>
                {(summary.unlockedExperiences ?? []).length === 0 ? (
                  <div className="mt-4 text-sm text-copy-55">
                    Nothing unlocked yet. Scan the QR code on a participating product to unlock your first experience.
                  </div>
                ) : (
                  <>
                    <ul className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {(allExperiences ?? summary.unlockedExperiences ?? []).map((experience) => (
                        <li key={experience.slug}>
                          <Link
                            href={experience.href}
                            className="block rounded-xl border border-edge/10 bg-glass-5 px-4 py-3 hover:bg-glass-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-edge/40"
                          >
                            <div className="text-sm font-medium text-ink">{experience.title}</div>
                            {experience.creatorName ? (
                              <div className="text-xs text-copy-60">by {experience.creatorName}</div>
                            ) : null}
                          </Link>
                        </li>
                      ))}
                    </ul>
                    {(summary.unlockedExperiencesTotal ?? 0) > (allExperiences ?? summary.unlockedExperiences ?? []).length ? (
                      <div className="mt-3 text-xs text-copy-55">
                        Showing {(allExperiences ?? summary.unlockedExperiences ?? []).length} of {summary.unlockedExperiencesTotal} unlocked experiences.
                      </div>
                    ) : null}
                    {allExperiences === null && (summary.unlockedExperiencesTotal ?? 0) > (summary.unlockedExperiences ?? []).length ? (
                      <button
                        type="button"
                        onClick={() => void loadAllExperiences()}
                        disabled={allExperiencesLoading}
                        className="mt-2 text-xs font-medium text-ink underline disabled:opacity-60"
                      >
                        {allExperiencesLoading ? "Loading..." : `View all ${summary.unlockedExperiencesTotal} experiences`}
                      </button>
                    ) : null}
                    {allExperiencesError ? (
                      <p role="alert" className="mt-2 text-xs text-red-700 dark:text-red-300">
                        {allExperiencesError}
                      </p>
                    ) : null}
                  </>
                )}
              </CardContent>
            </Card>
            ) : null}

            {/* Recent activity list: hidden while empty */}
            {learner.showActivity ? (
            <Card className="rounded-2xl border border-edge/10 bg-glass-5 backdrop-blur-xl">
              <CardContent className="p-6">
                <div className="text-sm font-semibold text-copy-75">
                  Recent Activity
                </div>
                <div className="mt-4 space-y-3">
                  {(summary.recentActivity ?? []).length === 0 ? (
                    <div className="text-sm text-copy-55">
                      No activity yet. Open an unlocked experience to get started.
                    </div>
                  ) : (
                    (summary.recentActivity ?? []).map((a, idx) => {
                      const content = (
                        <>
                          <div>
                            <div className="text-sm font-medium text-ink">{a.label}</div>
                            {a.detail ? <div className="text-xs text-copy-60">{a.detail}</div> : null}
                          </div>
                          {a.at ? <div className="text-xs text-copy-55">{a.at}</div> : null}
                        </>
                      );
                      const rowClass =
                        "flex items-start justify-between gap-4 rounded-xl border border-edge/10 bg-glass-5 px-4 py-3";
                      return a.href ? (
                        <Link
                          key={idx}
                          href={a.href}
                          className={`${rowClass} hover:bg-glass-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-edge/40`}
                        >
                          {content}
                        </Link>
                      ) : (
                        <div key={idx} className={rowClass}>
                          {content}
                        </div>
                      );
                    })
                  )}
                </div>
              </CardContent>
            </Card>
            ) : null}
          </>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex items-center justify-center min-h-screen text-copy-80">
      <p>Access Denied or Unknown Role</p>
    </div>
  );
}
