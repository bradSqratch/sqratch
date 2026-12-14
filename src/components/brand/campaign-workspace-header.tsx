"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useBrandFetch } from "@/components/brand/brand-fetch";
import { CampaignReadinessStrip } from "@/components/brand/campaign-readiness-strip";
import {
  campaignWorkspaceTabs,
  isCampaignWorkspaceTabActive,
} from "@/lib/campaign-workspace";

import { CAMPAIGN_SAVED_EVENT } from "@/lib/campaign-workspace";

type CampaignHeaderData = { id: string; name: string; isActive: boolean };

/**
 * Persistent campaign header + tab row for every page under
 * `/dashboard/brand/campaigns/[id]/*`. Navigation only: it renders ordinary
 * links to existing pages, so the sidebar layout's unsaved-changes guard still
 * intercepts them, and it never gates any page. A failed campaign fetch leaves
 * a neutral title and the tabs still work.
 */
export function CampaignWorkspaceHeader({ campaignId }: { campaignId: string }) {
  const pathname = usePathname();
  const brandFetch = useBrandFetch();
  const [campaign, setCampaign] = useState<CampaignHeaderData | null>(null);
  const [savedTick, setSavedTick] = useState(0);

  // The edit form stays on its page after saving, so it announces the save instead of navigating.
  useEffect(() => {
    const onSaved = () => setSavedTick((tick) => tick + 1);
    window.addEventListener(CAMPAIGN_SAVED_EVENT, onSaved);
    return () => window.removeEventListener(CAMPAIGN_SAVED_EVENT, onSaved);
  }, []);

  // Re-read on navigation, or after a save, so a rename or activation shows up here.
  useEffect(() => {
    let cancelled = false;
    brandFetch<CampaignHeaderData>(`/api/brand/campaigns/${encodeURIComponent(campaignId)}`)
      .then((data) => {
        if (!cancelled) setCampaign(data);
      })
      .catch(() => {
        /* soft-fail: keep the neutral header */
      });
    return () => {
      cancelled = true;
    };
  }, [brandFetch, campaignId, pathname, savedTick]);

  const tabs = useMemo(
    () => campaignWorkspaceTabs(campaignId, campaign?.name),
    [campaignId, campaign?.name],
  );

  return (
    <div className="space-y-4 px-6 pt-6 text-ink sm:px-8 sm:pt-8" data-testid="campaign-workspace-header">
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href="/dashboard/brand/campaigns"
          className="text-sm text-copy-65 underline-offset-4 hover:text-ink hover:underline"
        >
          &larr; All campaigns
        </Link>
        <span className="text-copy-65" aria-hidden>
          /
        </span>
        <span className="text-lg font-semibold tracking-tight">
          {campaign?.name ?? "Campaign"}
        </span>
        {campaign ? (
          <span
            className={`rounded-full border px-2.5 py-0.5 text-xs ${
              campaign.isActive
                ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                : "border-edge/20 text-copy-65"
            }`}
          >
            {campaign.isActive ? "Active" : "Inactive"}
          </span>
        ) : null}
      </div>

      <nav aria-label="Campaign sections" className="flex flex-wrap gap-1 border-b border-edge/10">
        {tabs.map((tab) => {
          const active = isCampaignWorkspaceTabActive(tab, pathname);
          return (
            <Link
              key={tab.key}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={`-mb-px border-b-2 px-3 py-2 text-sm transition-colors ${
                active
                  ? "border-ink font-medium text-ink"
                  : "border-transparent text-copy-65 hover:text-ink"
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>

      <CampaignReadinessStrip campaignId={campaignId} refreshKey={`${pathname}:${savedTick}`} />
    </div>
  );
}
