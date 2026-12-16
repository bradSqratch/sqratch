"use client";

import { useEffect, useState } from "react";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { FUNNEL_CAPTION, parseFunnelStages, type FunnelStage } from "@/lib/analytics-funnel";

type Filters = {
  dateFrom?: string;
  dateTo?: string;
  dateBasis?: string;
  campaignId?: string;
  experienceId?: string;
};

/**
 * Stage counts for the period, one row per stage with its own unit and date
 * basis. Deliberately a plain table: no bars, no stage-to-stage comparison, no
 * percentage. Loads on its own, so a failure here never blanks the page around it.
 */
export function FunnelStageCounts({ endpoint, filters }: { endpoint: string; filters: Filters }) {
  const { dateFrom, dateTo, dateBasis, campaignId, experienceId } = filters;
  const [stages, setStages] = useState<FunnelStage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setStages(null);
    setError(null);
    const query = new URLSearchParams();
    if (dateFrom) query.set("dateFrom", dateFrom);
    if (dateTo) query.set("dateTo", dateTo);
    if (dateBasis) query.set("dateBasis", dateBasis);
    if (campaignId) query.set("campaignId", campaignId);
    if (experienceId) query.set("experienceId", experienceId);

    fetchJson<{ stages?: unknown }>(`${endpoint}?${query.toString()}`)
      .then((result) => {
        if (!active) return;
        const parsed = parseFunnelStages(result?.stages);
        if (!parsed) {
          setError("Stage counts came back in an unexpected format.");
          return;
        }
        setStages(parsed);
      })
      .catch((loadError) => {
        if (!active) return;
        setError(getErrorMessage(loadError, "Failed to load stage counts."));
      });
    return () => {
      active = false;
    };
  }, [endpoint, dateFrom, dateTo, dateBasis, campaignId, experienceId, attempt]);

  const empty = stages !== null && stages.every((stage) => !stage.count);

  return (
    <div className="rounded-2xl border border-edge/15 bg-glass-6 p-5 text-ink backdrop-blur-xl">
      <h2 className="text-lg font-semibold">Stage counts</h2>
      <p className="mt-1 text-sm text-copy-65">{FUNNEL_CAPTION}</p>
      {error ? (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-3">
          <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
          <button
            type="button"
            onClick={() => setAttempt((value) => value + 1)}
            className="rounded-md border border-edge/20 px-3 py-1 text-sm text-ink"
          >
            Retry
          </button>
        </div>
      ) : stages === null ? (
        <p role="status" className="mt-3 text-sm text-copy-65">Loading stage counts...</p>
      ) : empty ? (
        <p className="mt-3 text-sm text-copy-65">No activity was recorded for these stages in this period.</p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="text-copy-55">
              <tr>
                <th className="pb-3">Stage</th>
                <th className="pb-3">Count</th>
                <th className="pb-3">Counted as</th>
                <th className="pb-3">Date used (UTC)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-edge/10">
              {stages.map((stage) => (
                <tr key={stage.key}>
                  <td className="py-3 align-top">
                    <p className="font-medium">{stage.label}</p>
                    {stage.note && <p className="mt-0.5 max-w-md text-xs text-copy-45">{stage.note}</p>}
                  </td>
                  <td className="py-3 align-top">{stage.count === null ? "Not available" : stage.count}</td>
                  <td className="py-3 align-top">{stage.unit}</td>
                  <td className="py-3 align-top text-xs text-copy-55">{stage.basis}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
