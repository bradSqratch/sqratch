"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useBrandFetch } from "@/components/brand/brand-fetch";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { nextReadinessStep } from "@/lib/campaign-readiness";
import type {
  CampaignReadiness,
  CampaignReadinessLevel,
} from "@/lib/campaign-readiness";

const LEVEL_LABEL: Record<CampaignReadinessLevel, string> = {
  BLOCKER: "Blocker",
  WARNING: "Warning",
  PROVIDER_LIMITATION: "Provider limitation",
  OPTIONAL: "Optional",
};

const LEVEL_CLASS: Record<CampaignReadinessLevel, string> = {
  BLOCKER: "border-red-500/40 text-red-600 dark:text-red-400",
  WARNING: "border-amber-500/40 text-amber-600 dark:text-amber-400",
  PROVIDER_LIMITATION: "border-sky-500/40 text-sky-600 dark:text-sky-400",
  OPTIONAL: "border-edge/20 text-copy-65",
};

function summarize(readiness: CampaignReadiness): string {
  const count = (level: CampaignReadinessLevel) =>
    readiness.items.filter((item) => item.level === level).length;
  const parts: string[] = [];
  const blockers = count("BLOCKER");
  const warnings = count("WARNING");
  if (blockers) parts.push(`${blockers} blocker${blockers === 1 ? "" : "s"}`);
  if (warnings) parts.push(`${warnings} warning${warnings === 1 ? "" : "s"}`);
  if (parts.length === 0) {
    return readiness.items.length
      ? "Ready, with optional suggestions"
      : "Ready";
  }
  return parts.join(", ");
}

/**
 * Compact, collapsible, ADVISORY readiness summary. It is fetched lazily and
 * fails soft: while loading, or if the request fails, it renders nothing (or a
 * quiet "unavailable" note) and never blocks the page or any save.
 */
export function CampaignReadinessStrip({
  campaignId,
  refreshKey,
}: {
  campaignId: string;
  refreshKey?: string;
}) {
  const brandFetch = useBrandFetch();
  const [readiness, setReadiness] = useState<CampaignReadiness | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [open, setOpen] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    brandFetch<CampaignReadiness>(
      `/api/brand/campaigns/${encodeURIComponent(campaignId)}/readiness`,
    )
      .then((data) => {
        if (cancelled) return;
        setReadiness(data);
        setUnavailable(false);
      })
      .catch(() => {
        if (!cancelled) setUnavailable(true);
      });
    return () => {
      cancelled = true;
    };
  }, [brandFetch, campaignId, refreshKey, reloadToken]);

  if (!readiness) {
    return unavailable ? (
      <p
        className="text-xs text-copy-65"
        data-testid="campaign-readiness-unavailable"
        role="status"
      >
        Campaign readiness is unavailable right now.{" "}
        <button
          type="button"
          className="underline underline-offset-4"
          onClick={() => setReloadToken((token) => token + 1)}
        >
          Retry
        </button>
      </p>
    ) : null;
  }

  const nextStep = nextReadinessStep(readiness);

  return (
    <div className="space-y-2">
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        className="rounded-lg border border-edge/10 bg-inset/10"
        data-testid="campaign-readiness-strip"
      >
        <CollapsibleTrigger className="flex w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm">
          <span>
            <span className="font-medium">Campaign readiness</span>
            <span className="text-copy-65">
              {" "}
              &middot; {summarize(readiness)}
            </span>
          </span>
          <span className="text-xs text-copy-65">{open ? "Hide" : "Show"}</span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="space-y-2 border-t border-edge/10 px-4 py-3">
            {readiness.items.length === 0 ? (
              <p className="text-sm text-copy-65">
                Nothing to fix. This campaign is ready.
              </p>
            ) : (
              <ul className="space-y-2">
                {readiness.items.map((item) => (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-start gap-2 text-sm"
                  >
                    <span
                      className={`rounded-full border px-2 py-0.5 text-xs ${LEVEL_CLASS[item.level]}`}
                    >
                      {LEVEL_LABEL[item.level]}
                    </span>
                    <span className="min-w-0 flex-1">{item.message}</span>
                    <Link
                      href={item.href}
                      className="text-sm underline underline-offset-4 hover:text-copy-65"
                    >
                      {item.linkLabel}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center justify-between pt-1">
              <p className="text-xs text-copy-65">
                Advisory only. It never prevents saving or activating a
                campaign.
              </p>
              <button
                type="button"
                onClick={() => setReloadToken((token) => token + 1)}
                className="text-xs underline underline-offset-4 hover:text-copy-65"
              >
                Refresh
              </button>
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
      {/* The most useful next task stays visible without opening the details. */}
      {nextStep ? (
        <p
          className="px-1 text-sm text-copy-75"
          data-testid="campaign-next-step"
        >
          <span className="font-medium">Next:</span> {nextStep.message}{" "}
          <Link
            href={nextStep.href}
            className="underline underline-offset-4 hover:text-copy-65"
          >
            {nextStep.linkLabel}
          </Link>
        </p>
      ) : null}
    </div>
  );
}
