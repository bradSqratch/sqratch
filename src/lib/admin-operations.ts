import type { CommerceConnectionStatus, CommerceProvider } from "@prisma/client";
import prisma from "@/lib/prisma";
import { WELCOME_EMAIL_MAX_ATTEMPTS, WELCOME_EMAIL_STALE_CLAIM_MS } from "@/lib/welcome-email-worker";
import { DEFAULT_STAGED_MAX_AGE_MS, MAX_CLEANUP_ATTEMPTS } from "@/lib/staged-assets";
import { loadSyncSummaries, serializeSyncSummary, STALE_RUNNING_AFTER_MS } from "@/lib/commerce/sync-summary";

/**
 * P40 — read-only operations visibility for superadmins.
 *
 * Every figure is an aggregate: a `count` plus the single oldest row's timestamp
 * (`orderBy asc, take 1`), over a status/age predicate that an existing index
 * serves. Nothing here writes, claims, locks or changes worker behaviour, and
 * nothing selects customer personal data (no emails, customer names or order
 * contents): only counts, timestamps, brand names and provider labels.
 */

export const CONNECTION_LIST_LIMIT = 20;
/** Reward reconciliation ignores POINTS_DEBITED rows younger than this (see reward-reconciliation.ts). */
export const SHOPIFY_RECONCILE_MIN_AGE_MS = 5 * 60 * 1000;
/** Commerce7 reconciliation stops picking a claim after this many attempts (see commerce7-rewards.ts). */
export const COMMERCE7_MAX_RECONCILE_ATTEMPTS = 20;
const STALE_RUN_CANDIDATE_LIMIT = 100;

export type Backlog = {
  count: number;
  oldestAt: Date | null;
  oldestAgeMs: number | null;
};

export type OperationsConnection = {
  connectionId: string;
  brandName: string;
  provider: CommerceProvider;
  status: CommerceConnectionStatus;
  lastCompletedSyncAt: Date | null;
  lastSyncAttempt: {
    status: "RUNNING" | "SUCCEEDED" | "PARTIAL" | "FAILED";
    startedAt: Date;
    finishedAt: Date | null;
    stale: boolean;
  } | null;
  /** True when the latest attempt is a RUNNING run that never finished. */
  didNotFinish: boolean;
};

export type ProviderConnectionCounts = {
  provider: CommerceProvider;
  connected: number;
  unhealthy: number;
  disconnected: number;
  pending: number;
};

export type AdminOperationsReport = {
  asOf: Date;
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
    byProvider: ProviderConnectionCounts[];
    /** Connections whose latest sync attempt is a RUNNING run that never finished. */
    staleSyncCount: number;
    list: OperationsConnection[];
    listTruncated: boolean;
  } | null;
  approvals: {
    creator: Backlog;
    brand: Backlog;
  } | null;
  stagedAssets: {
    stagedOverdue: Backlog;
    cleanupClaimed: Backlog;
    cleanupExhausted: Backlog;
  } | null;
  /** Sections whose queries failed; the rest of the report is still valid. */
  unavailable: string[];
};

type Db = Pick<
  typeof prisma,
  | "emailQueue"
  | "commerceRewardRedemption"
  | "commerceConnection"
  | "commerceProductSyncRun"
  | "creatorRequest"
  | "brandRequest"
  | "stagedAsset"
>;

function backlog(count: number, oldestAt: Date | null | undefined, now: Date): Backlog {
  const at = count > 0 ? (oldestAt ?? null) : null;
  return { count, oldestAt: at, oldestAgeMs: at ? Math.max(0, now.getTime() - at.getTime()) : null };
}

async function emailSection(db: Db, now: Date): Promise<NonNullable<AdminOperationsReport["welcomeEmails"]>> {
  const staleBefore = new Date(now.getTime() - WELCOME_EMAIL_STALE_CLAIM_MS);
  const pending = { template: "WELCOME", status: "PENDING", attempts: { lt: WELCOME_EMAIL_MAX_ATTEMPTS } } as const;
  const staleSending = {
    template: "WELCOME" as const,
    status: "SENDING" as const,
    OR: [{ claimedAt: { lte: staleBefore } }, { claimedAt: null, createdAt: { lte: staleBefore } }],
  };
  const failed = { template: "WELCOME", status: "FAILED" } as const;
  const oldest = (where: object) =>
    db.emailQueue.findFirst({ where, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
  const [pc, po, sc, so, fc, fo] = await Promise.all([
    db.emailQueue.count({ where: pending }),
    oldest(pending),
    db.emailQueue.count({ where: staleSending }),
    oldest(staleSending),
    db.emailQueue.count({ where: failed }),
    oldest(failed),
  ]);
  return {
    pending: backlog(pc, po?.createdAt, now),
    staleSending: backlog(sc, so?.createdAt, now),
    failed: backlog(fc, fo?.createdAt, now),
  };
}

async function rewardsSection(db: Db, now: Date): Promise<NonNullable<AdminOperationsReport["rewards"]>> {
  const reconcileBefore = new Date(now.getTime() - SHOPIFY_RECONCILE_MIN_AGE_MS);
  const open = { status: "POINTS_DEBITED" } as const;
  const c7 = { ...open, provider: "COMMERCE7", needsManualReview: false } as const;
  const where = {
    shopifyReconciliation: { ...open, provider: "SHOPIFY", needsManualReview: false, createdAt: { lt: reconcileBefore } },
    shopifyManualReview: { ...open, provider: "SHOPIFY", needsManualReview: true },
    c7Outstanding: { ...c7, reconcileAttempts: { lt: COMMERCE7_MAX_RECONCILE_ATTEMPTS } },
    c7Awaiting: { ...c7, provisioningState: { in: ["AWAITING_CUSTOMER", "AWAITING_ELIGIBILITY"] } },
    c7Exhausted: { ...c7, reconcileAttempts: { gte: COMMERCE7_MAX_RECONCILE_ATTEMPTS } },
    c7Manual: { ...open, provider: "COMMERCE7", needsManualReview: true },
  } as const;
  const measure = async (w: object) => {
    const [count, oldest] = await Promise.all([
      db.commerceRewardRedemption.count({ where: w }),
      db.commerceRewardRedemption.findFirst({ where: w, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    ]);
    return backlog(count, oldest?.createdAt, now);
  };
  const [shopifyReconciliation, shopifyManualReview, outstanding, awaitingCustomerOrStore, retriesExhausted, manualReview] =
    await Promise.all([
      measure(where.shopifyReconciliation),
      measure(where.shopifyManualReview),
      measure(where.c7Outstanding),
      measure(where.c7Awaiting),
      measure(where.c7Exhausted),
      measure(where.c7Manual),
    ]);
  return { shopifyReconciliation, shopifyManualReview, commerce7: { outstanding, awaitingCustomerOrStore, retriesExhausted, manualReview } };
}

const UNHEALTHY: CommerceConnectionStatus[] = ["REQUIRES_RECONNECT", "ERROR"];

async function connectionsSection(db: Db, now: Date): Promise<NonNullable<AdminOperationsReport["connections"]>> {
  const staleCutoff = new Date(now.getTime() - STALE_RUNNING_AFTER_MS);
  const [groups, unhealthyRows, staleRuns] = await Promise.all([
    db.commerceConnection.groupBy({ by: ["provider", "status"], _count: { _all: true } }),
    db.commerceConnection.findMany({
      where: { status: { in: UNHEALTHY } },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: CONNECTION_LIST_LIMIT + 1,
      select: { id: true, brandId: true, provider: true, status: true, brand: { select: { name: true } } },
    }),
    db.commerceProductSyncRun.findMany({
      where: { status: "RUNNING", startedAt: { lt: staleCutoff } },
      orderBy: { startedAt: "asc" },
      take: STALE_RUN_CANDIDATE_LIMIT,
      distinct: ["connectionId"],
      select: { connectionId: true },
    }),
  ]);

  const byProvider = new Map<CommerceProvider, ProviderConnectionCounts>();
  for (const group of groups) {
    const row = byProvider.get(group.provider) ?? { provider: group.provider, connected: 0, unhealthy: 0, disconnected: 0, pending: 0 };
    const n = group._count._all;
    if (group.status === "CONNECTED") row.connected += n;
    else if (UNHEALTHY.includes(group.status)) row.unhealthy += n;
    else if (group.status === "PENDING") row.pending += n;
    else row.disconnected += n;
    byProvider.set(group.provider, row);
  }

  // A RUNNING run only means "did not finish" when it is the connection's latest
  // attempt, so stale candidates are resolved through the shared sync-summary rule.
  const unhealthyIds = new Set(unhealthyRows.map((row) => row.id));
  const staleIds = staleRuns.map((run) => run.connectionId).filter((id) => !unhealthyIds.has(id));
  const staleRows = staleIds.length
    ? await db.commerceConnection.findMany({
        where: { id: { in: staleIds }, status: { notIn: UNHEALTHY } },
        select: { id: true, brandId: true, provider: true, status: true, brand: { select: { name: true } } },
      })
    : [];

  const candidates = [...unhealthyRows, ...staleRows];
  const detailed = await Promise.all(
    candidates.map(async (row): Promise<OperationsConnection> => {
      const summaries = await loadSyncSummaries(row.brandId, [row.id], db).catch(() => null);
      const serialized = serializeSyncSummary(summaries?.get(row.id), now);
      const attempt = serialized.lastSyncAttempt;
      return {
        connectionId: row.id,
        brandName: row.brand.name,
        provider: row.provider,
        status: row.status,
        lastCompletedSyncAt: serialized.lastCompletedSyncAt,
        lastSyncAttempt: attempt
          ? { status: attempt.status, startedAt: attempt.startedAt, finishedAt: attempt.finishedAt, stale: attempt.stale }
          : null,
        didNotFinish: attempt?.stale === true,
      };
    }),
  );
  const staleSyncCount = detailed.filter((row) => row.didNotFinish).length;
  // Stale-run candidates that turned out to have a newer finished attempt are healthy: not listed.
  const unhealthyCount = unhealthyRows.length;
  const listed = detailed.filter((row, index) => index < unhealthyCount || row.didNotFinish);
  return {
    byProvider: [...byProvider.values()].sort((a, b) => a.provider.localeCompare(b.provider)),
    staleSyncCount,
    list: listed.slice(0, CONNECTION_LIST_LIMIT),
    listTruncated: listed.length > CONNECTION_LIST_LIMIT,
  };
}

async function approvalsSection(db: Db, now: Date): Promise<NonNullable<AdminOperationsReport["approvals"]>> {
  const where = { status: "PENDING" } as const;
  const orderBy = { createdAt: "asc" } as const;
  const select = { createdAt: true } as const;
  const [cc, co, bc, bo] = await Promise.all([
    db.creatorRequest.count({ where }),
    db.creatorRequest.findFirst({ where, orderBy, select }),
    db.brandRequest.count({ where }),
    db.brandRequest.findFirst({ where, orderBy, select }),
  ]);
  return { creator: backlog(cc, co?.createdAt, now), brand: backlog(bc, bo?.createdAt, now) };
}

async function stagedAssetsSection(db: Db, now: Date): Promise<NonNullable<AdminOperationsReport["stagedAssets"]>> {
  const cutoff = new Date(now.getTime() - DEFAULT_STAGED_MAX_AGE_MS);
  const overdue = { status: "STAGED", createdAt: { lt: cutoff } } as const;
  const claimed = { status: "CLEANUP_CLAIMED", attempts: { lt: MAX_CLEANUP_ATTEMPTS } } as const;
  const exhausted = { status: "CLEANUP_CLAIMED", attempts: { gte: MAX_CLEANUP_ATTEMPTS } } as const;
  const [oc, oo, cc, co, ec, eo] = await Promise.all([
    db.stagedAsset.count({ where: overdue }),
    db.stagedAsset.findFirst({ where: overdue, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    db.stagedAsset.count({ where: claimed }),
    db.stagedAsset.findFirst({ where: claimed, orderBy: { cleanupClaimedAt: "asc" }, select: { cleanupClaimedAt: true, createdAt: true } }),
    db.stagedAsset.count({ where: exhausted }),
    db.stagedAsset.findFirst({ where: exhausted, orderBy: { cleanupClaimedAt: "asc" }, select: { cleanupClaimedAt: true, createdAt: true } }),
  ]);
  return {
    stagedOverdue: backlog(oc, oo?.createdAt, now),
    cleanupClaimed: backlog(cc, co ? (co.cleanupClaimedAt ?? co.createdAt) : null, now),
    cleanupExhausted: backlog(ec, eo ? (eo.cleanupClaimedAt ?? eo.createdAt) : null, now),
  };
}

/**
 * Builds the report. `now` is a parameter so tests can pin ages. A failing
 * section is reported in `unavailable` and left null instead of failing the page.
 */
export async function getAdminOperationsReport(now: Date = new Date(), db: Db = prisma): Promise<AdminOperationsReport> {
  const unavailable: string[] = [];
  const settle = async <T>(name: string, run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (error) {
      console.error(`[admin/operations] ${name} unavailable:`, error instanceof Error ? error.message : "unknown error");
      unavailable.push(name);
      return null;
    }
  };
  const [welcomeEmails, rewards, connections, approvals, stagedAssets] = await Promise.all([
    settle("welcomeEmails", () => emailSection(db, now)),
    settle("rewards", () => rewardsSection(db, now)),
    settle("connections", () => connectionsSection(db, now)),
    settle("approvals", () => approvalsSection(db, now)),
    settle("stagedAssets", () => stagedAssetsSection(db, now)),
  ]);
  return { asOf: now, welcomeEmails, rewards, connections, approvals, stagedAssets, unavailable };
}

// ---------------------------------------------------------------------------
// Brand-scoped ingestion health (shown on the brand Store page)
// ---------------------------------------------------------------------------

export const INGESTION_SAMPLE_LIMIT = 200;

export type BrandIngestionHealth = {
  sampleSize: number;
  /** Orders in the sample that carry a provider order date, so lag is measurable. */
  lagSampleSize: number;
  medianLagMs: number | null;
  maxLagMs: number | null;
  attributedOrders: number;
};

type OrderDb = { commerceOrder: Pick<typeof prisma.commerceOrder, "findMany"> };

/** Median of a non-empty, ascending-sorted list. */
function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export function summarizeIngestion(
  orders: Array<{ createdAt: Date; providerCreatedAt: Date | null; attributionId: string | null }>,
): BrandIngestionHealth {
  const lags = orders
    .filter((order) => order.providerCreatedAt)
    .map((order) => Math.max(0, order.createdAt.getTime() - order.providerCreatedAt!.getTime()))
    .sort((a, b) => a - b);
  return {
    sampleSize: orders.length,
    lagSampleSize: lags.length,
    medianLagMs: lags.length ? median(lags) : null,
    maxLagMs: lags.length ? lags[lags.length - 1] : null,
    attributedOrders: orders.filter((order) => order.attributionId).length,
  };
}

/**
 * The brand's most recent <= 200 orders on its connection, newest ingested first
 * (index `brandId, createdAt`). Selects timestamps and the presence of an
 * attribution link only; no customer data, order contents or amounts.
 */
export async function getBrandIngestionHealth(
  brandId: string,
  connectionId: string,
  db: OrderDb = prisma,
): Promise<BrandIngestionHealth> {
  const orders = await db.commerceOrder.findMany({
    where: { brandId, connectionId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: INGESTION_SAMPLE_LIMIT,
    select: { createdAt: true, providerCreatedAt: true, attributionId: true },
  });
  return summarizeIngestion(orders);
}
