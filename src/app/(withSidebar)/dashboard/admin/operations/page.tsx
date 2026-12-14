"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AdminPageShell } from "@/components/admin/page-shell";
import {
  fetchJson,
  getErrorMessage,
} from "@/components/experience/client-utils";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";
import {
  rankOperationsSections,
  type OperationsSectionId,
} from "@/lib/admin-work-queue";

// Read-only page: it only ever GETs /api/admin/operations.

type Backlog = {
  count: number;
  oldestAt: string | null;
  oldestAgeMs: number | null;
};
type ListedConnection = {
  connectionId: string;
  brandName: string;
  provider: "SHOPIFY" | "COMMERCE7";
  status: string;
  lastCompletedSyncAt: string | null;
  lastSyncAttempt: {
    status: string;
    startedAt: string;
    finishedAt: string | null;
    stale: boolean;
  } | null;
  didNotFinish: boolean;
};
type Report = {
  asOf: string;
  welcomeEmails: {
    pending: Backlog;
    staleSending: Backlog;
    failed: Backlog;
  } | null;
  rewards: {
    shopifyReconciliation: Backlog;
    shopifyManualReview: Backlog;
    commerce7: {
      outstanding: Backlog;
      awaitingCustomerOrStore: Backlog;
      retriesExhausted: Backlog;
      manualReview: Backlog;
    };
  } | null;
  connections: {
    byProvider: Array<{
      provider: string;
      connected: number;
      unhealthy: number;
      disconnected: number;
      pending: number;
    }>;
    staleSyncCount: number;
    list: ListedConnection[];
    listTruncated: boolean;
  } | null;
  approvals: { creator: Backlog; brand: Backlog } | null;
  stagedAssets: {
    stagedOverdue: Backlog;
    cleanupClaimed: Backlog;
    cleanupExhausted: Backlog;
  } | null;
  unavailable: string[];
};

const PROVIDERS: Record<string, string> = {
  SHOPIFY: "Shopify",
  COMMERCE7: "Commerce7",
};
const STATUS_LABELS: Record<string, string> = {
  CONNECTED: "Connected",
  REQUIRES_RECONNECT: "Needs reconnect",
  ERROR: "Error",
  DISCONNECTED: "Disconnected",
  UNINSTALLED: "Uninstalled",
  PENDING: "Pending",
};

const ATTEMPT_LABELS: Record<string, string> = {
  RUNNING: "In progress",
  SUCCEEDED: "Succeeded",
  PARTIAL: "Partly completed",
  FAILED: "Failed",
};

function formatAge(ms: number | null): string {
  if (ms === null) return "";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} days`;
}

function formatDateTime(value: string | null): string {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Never";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function Metric({
  label,
  backlog,
  hint,
}: {
  label: string;
  backlog: Backlog;
  hint?: string;
}) {
  const empty = backlog.count === 0;
  return (
    <div className="rounded-2xl border border-edge/10 bg-inset/20 p-4">
      <p className="text-sm text-copy-55">{label}</p>
      {empty ? (
        <p className="mt-2 text-sm text-copy-70">Nothing waiting</p>
      ) : (
        <>
          <p className="mt-2 text-2xl font-semibold">{backlog.count}</p>
          <p className="mt-1 text-xs text-copy-55">
            Oldest waiting {formatAge(backlog.oldestAgeMs)}
          </p>
        </>
      )}
      {hint ? (
        <p className="mt-2 text-[11px] leading-4 text-copy-40">{hint}</p>
      ) : null}
    </div>
  );
}

function Section({
  title,
  description,
  unavailable,
  children,
}: {
  title: string;
  description: string;
  unavailable: boolean;
  children: React.ReactNode;
}) {
  return (
    <PageCard>
      <div className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold">{title}</h2>
          <p className="mt-1 text-sm text-copy-55">{description}</p>
        </div>
        {unavailable ? (
          <p
            role="status"
            className="text-sm text-amber-700 dark:text-amber-200"
          >
            This section could not be loaded just now. Refresh to try again.
          </p>
        ) : (
          children
        )}
      </div>
    </PageCard>
  );
}

function buildSectionNodes(
  report: Report,
): Record<OperationsSectionId, React.ReactNode> {
  return {
    approvals: (
      <Section
        title="Pending approvals"
        description="Creator and brand requests waiting for a decision."
        unavailable={!report.approvals}
      >
        {report.approvals ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Metric
                label="Creator requests"
                backlog={report.approvals.creator}
              />
              <Metric label="Brand requests" backlog={report.approvals.brand} />
            </div>
            {report.approvals.creator.count + report.approvals.brand.count >
            0 ? (
              <Link
                href="/dashboard/admin/approvals"
                className="inline-block text-sm underline"
              >
                Review pending approvals
              </Link>
            ) : null}
          </div>
        ) : null}
      </Section>
    ),
    welcomeEmails: (
      <Section
        title="Welcome emails"
        description="Queued welcome emails and their oldest waiting item."
        unavailable={!report.welcomeEmails}
      >
        {report.welcomeEmails ? (
          <div className="grid gap-3 sm:grid-cols-3">
            <Metric label="Pending" backlog={report.welcomeEmails.pending} />
            <Metric
              label="Stuck sending"
              backlog={report.welcomeEmails.staleSending}
              hint="Claimed by a worker that never reported back."
            />
            <Metric
              label="Failed for good"
              backlog={report.welcomeEmails.failed}
            />
          </div>
        ) : null}
      </Section>
    ),
    rewards: (
      <Section
        title="Reward redemptions"
        description="Claims whose points were debited but that have not been issued."
        unavailable={!report.rewards}
      >
        {report.rewards ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Metric
                label="Shopify awaiting reconciliation"
                backlog={report.rewards.shopifyReconciliation}
                hint="Older than 5 minutes."
              />
              <Metric
                label="Shopify needing manual review"
                backlog={report.rewards.shopifyManualReview}
              />
            </div>
            <p className="text-sm font-medium text-copy-80">
              Commerce7 provisioning
            </p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Metric
                label="Outstanding"
                backlog={report.rewards.commerce7.outstanding}
              />
              <Metric
                label="Waiting on customer or store"
                backlog={report.rewards.commerce7.awaitingCustomerOrStore}
              />
              <Metric
                label="Retries used up"
                backlog={report.rewards.commerce7.retriesExhausted}
              />
              <Metric
                label="Needing manual review"
                backlog={report.rewards.commerce7.manualReview}
              />
            </div>
          </div>
        ) : null}
      </Section>
    ),
    connections: (
      <Section
        title="Connection health"
        description="Store connections by provider, and connections that need attention."
        unavailable={!report.connections}
      >
        {report.connections ? (
          <div className="space-y-4">
            {report.connections.byProvider.length === 0 ? (
              <p className="text-sm text-copy-70">No connections yet.</p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {report.connections.byProvider.map((row) => (
                  <div
                    key={row.provider}
                    className="rounded-2xl border border-edge/10 bg-inset/20 p-4"
                  >
                    <p className="text-sm font-semibold">
                      {PROVIDERS[row.provider] ?? row.provider}
                    </p>
                    <p className="mt-2 text-sm text-copy-70">
                      {row.connected} connected · {row.unhealthy} unhealthy ·{" "}
                      {row.disconnected} disconnected
                      {row.pending ? ` · ${row.pending} pending` : ""}
                    </p>
                  </div>
                ))}
              </div>
            )}
            {report.connections.list.length === 0 ? (
              <p className="text-sm text-copy-70">
                Nothing waiting. No connection needs attention.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead className="text-xs text-copy-55">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Brand</th>
                      <th className="py-2 pr-3 font-medium">Provider</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 pr-3 font-medium">
                        Last successful sync
                      </th>
                      <th className="py-2 font-medium">Latest attempt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-edge/5">
                    {report.connections.list.map((row) => (
                      <tr key={row.connectionId}>
                        <td className="py-2 pr-3">{row.brandName}</td>
                        <td className="py-2 pr-3">
                          {PROVIDERS[row.provider] ?? row.provider}
                        </td>
                        <td className="py-2 pr-3">
                          {STATUS_LABELS[row.status] ?? row.status}
                        </td>
                        <td className="py-2 pr-3">
                          {formatDateTime(row.lastCompletedSyncAt)}
                        </td>
                        <td className="py-2">
                          {row.lastSyncAttempt
                            ? `${row.didNotFinish ? "Did not finish" : (ATTEMPT_LABELS[row.lastSyncAttempt.status] ?? row.lastSyncAttempt.status)} · ${formatDateTime(row.lastSyncAttempt.finishedAt ?? row.lastSyncAttempt.startedAt)}`
                            : "No sync attempted"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <Link
                  href="/dashboard/admin/brands"
                  className="mt-3 inline-block text-sm underline"
                >
                  Open brands
                </Link>
                {report.connections.listTruncated ? (
                  <p className="mt-2 text-xs text-copy-55">
                    Showing the first 20 connections that need attention.
                  </p>
                ) : null}
              </div>
            )}
          </div>
        ) : null}
      </Section>
    ),
    stagedAssets: (
      <Section
        title="Uploaded video cleanup"
        description="Abandoned or released lesson-video uploads waiting to be removed from storage."
        unavailable={!report.stagedAssets}
      >
        {report.stagedAssets ? (
          <div className="grid gap-3 sm:grid-cols-3">
            <Metric
              label="Abandoned uploads"
              backlog={report.stagedAssets.stagedOverdue}
              hint="Staged longer than 24 hours without being attached."
            />
            <Metric
              label="Awaiting deletion"
              backlog={report.stagedAssets.cleanupClaimed}
            />
            <Metric
              label="Deletion keeps failing"
              backlog={report.stagedAssets.cleanupExhausted}
            />
          </div>
        ) : null}
      </Section>
    ),
  };
}

export default function AdminOperationsPage() {
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await fetchJson<Report>("/api/admin/operations"));
    } catch (loadError) {
      setError(
        getErrorMessage(loadError, "Failed to load operations summary."),
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const ranked = report ? rankOperationsSections(report) : [];
  const SECTION_TITLES: Record<OperationsSectionId, string> = {
    approvals: "Pending approvals",
    welcomeEmails: "Welcome emails",
    rewards: "Reward redemptions",
    connections: "Connection health",
    stagedAssets: "Uploaded video cleanup",
  };
  const clearTitles = ranked
    .filter((section) => section.severity === "clear")
    .map((section) => SECTION_TITLES[section.id]);
  const sectionNodes: Record<OperationsSectionId, React.ReactNode> | null =
    report ? buildSectionNodes(report) : null;

  return (
    <AdminPageShell
      title="Operations"
      description="Read-only view of background work, connection health and pending approvals. Counts and ages only; no customer data."
      actions={
        <div className="flex items-center gap-3">
          {report ? (
            <span className="text-xs text-copy-55">
              As of {formatDateTime(report.asOf)}
            </span>
          ) : null}
          <Button
            variant="outline"
            disabled={loading}
            onClick={() => void load()}
            className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
          >
            {loading ? "Refreshing..." : "Refresh"}
          </Button>
        </div>
      }
    >
      {error ? (
        <PageCard>
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">
            {error}
          </p>
        </PageCard>
      ) : !report ? (
        <PageCard>
          <p className="text-sm text-copy-65">Loading operations summary...</p>
        </PageCard>
      ) : (
        <div className="space-y-5">
          {ranked
            .filter((section) => section.severity !== "clear")
            .map((section) => (
              <div key={section.id}>{sectionNodes?.[section.id]}</div>
            ))}
          {clearTitles.length > 0 ? (
            <PageCard>
              <p className="text-sm text-copy-70">
                <span className="font-medium">Nothing waiting:</span>{" "}
                {clearTitles.join(", ")}
              </p>
            </PageCard>
          ) : null}
        </div>
      )}
    </AdminPageShell>
  );
}
