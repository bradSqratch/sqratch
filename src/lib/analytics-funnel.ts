import type { PrismaClient } from "@prisma/client";
import { orderDateWhere, type OrderDateBasis } from "@/lib/commerce/order-date-basis";

/**
 * Funnel STAGE COUNTS for one period. Pure aside from the injected `db`.
 *
 * Each stage is what ONE table directly yields for the period, on that table's
 * own date column (stated per stage in `basis`, always UTC). The stages come
 * from different tables with different units (events, unlock rows, learner
 * records, orders), are not a cohort, and are NEVER divided by each other: no
 * rate, ratio or percentage exists anywhere in this module or its response.
 *
 * Nothing here invents a date. Lesson completions are counted from
 * `LessonProgress.completedAt`, which was never backfilled, so completions
 * recorded before it existed have no date and are excluded from every dated
 * period; the stage note says how many.
 *
 * Money is never shown. The positive-net stage counts ORDERS, so currencies
 * cannot be mixed. No customer or learner identity is selected or returned: only
 * `count` calls are made.
 */

export const FUNNEL_CAPTION = "Stage counts for the period. These are not conversion rates.";

export type FunnelStageUnit = "events" | "unlocks" | "learners" | "orders" | "completions";

export type FunnelStageKey =
  | "entry"
  | "unlock"
  | "lessonStart"
  | "lessonCompletion"
  | "qualification"
  | "merchantHandoff"
  | "attributedOrder"
  | "attributedOrderNetPositive";

export type FunnelStage = {
  key: FunnelStageKey;
  label: string;
  /** `null` when the table cannot be attributed to this scope; never a fabricated zero. */
  count: number | null;
  unit: FunnelStageUnit;
  /** Which date column places a record in the period (UTC). */
  basis: string;
  note?: string;
};

export type FunnelScope =
  | { brandId: string; campaignId?: string | null }
  | { creatorProfileId: string; experienceId?: string | null };

/** The requested campaign or experience is not the caller's (or does not exist). Routes answer 404. */
export class FunnelScopeNotFoundError extends Error {
  constructor() {
    super("Not found.");
    this.name = "FunnelScopeNotFoundError";
  }
}

export type FunnelDb = Pick<
  PrismaClient,
  | "analyticsEvent"
  | "campaign"
  | "campaignUnlock"
  | "lessonProgress"
  | "lessonQualification"
  | "commerceClickAttribution"
  | "commerceOrder"
  | "experience"
  | "creatorProfile"
>;

/** Same payment statuses and rule as the conversions report's "currently net positive" order. */
const NET_POSITIVE_STATUSES = ["PAID", "PARTIALLY_PAID", "PARTIALLY_REFUNDED"] as const;

const EVENT_BASIS = "AnalyticsEvent.createdAt (UTC)";
const EVENT_NOTE = "Events, not people: anonymous and signed-in activity is not deduplicated.";

function orderBasis(orderDateBasis: OrderDateBasis): string {
  return orderDateBasis === "provider"
    ? "CommerceOrder.providerCreatedAt, or createdAt when the store gave no date (UTC)"
    : "CommerceOrder.createdAt, when SQRATCH received the order (UTC)";
}

export async function buildFunnelStageCounts(input: {
  scope: FunnelScope;
  from: Date;
  to: Date;
  db: FunnelDb;
  orderDateBasis?: OrderDateBasis;
}): Promise<FunnelStage[]> {
  const { scope, from, to, db } = input;
  const orderDateBasis = input.orderDateBasis ?? "provider";
  const inRange = { gte: from, lte: to };
  const orderDate = orderDateWhere(orderDateBasis, { start: from, end: to });
  const ordersBasis = orderBasis(orderDateBasis);
  const netPositive = {
    financialStatus: { in: [...NET_POSITIVE_STATUSES] },
    netRevenueMinor: { gt: BigInt(0) },
  };

  if ("brandId" in scope) {
    const { brandId } = scope;
    const campaignId = scope.campaignId?.trim() || null;
    if (campaignId) {
      // The campaign must be this brand's own, or the request fails closed.
      const owned = await db.campaign.findFirst({ where: { id: campaignId, brandId }, select: { id: true } });
      if (!owned) throw new FunnelScopeNotFoundError();
    }
    const campaignScope = { campaign: { brandId }, ...(campaignId ? { campaignId } : {}) };
    const attribution = { attributedBrandId: brandId, ...(campaignId ? { entryCampaignId: campaignId } : {}) };
    const eventWhere = (name: string) => ({ name, createdAt: inRange, ...campaignScope });

    const [entry, unlock, start, handoff, orders, orders2] = await Promise.all([
      db.analyticsEvent.count({ where: eventWhere("qr_scan") }),
      db.campaignUnlock.count({ where: { createdAt: inRange, ...campaignScope } }),
      db.analyticsEvent.count({ where: eventWhere("lesson_started") }),
      db.commerceClickAttribution.count({ where: { ...attribution, createdAt: inRange } }),
      db.commerceOrder.count({ where: { brandId, AND: [orderDate, { attribution: { is: attribution } }] } }),
      db.commerceOrder.count({
        where: { brandId, ...netPositive, AND: [orderDate, { attribution: { is: attribution } }] },
      }),
    ]);

    return [
      { key: "entry", label: "Entry (QR scans)", count: entry, unit: "events", basis: EVENT_BASIS, note: EVENT_NOTE },
      {
        key: "unlock",
        label: "Unlock",
        count: unlock,
        unit: "unlocks",
        basis: "CampaignUnlock.createdAt (UTC)",
        note: "Distinct unlock records. A signed-in learner has one per campaign; anonymous unlocks are per browser session.",
      },
      { key: "lessonStart", label: "Lesson start", count: start, unit: "events", basis: EVENT_BASIS, note: EVENT_NOTE },
      {
        key: "lessonCompletion",
        label: "Lesson completion",
        count: null,
        unit: "completions",
        basis: "Not recorded by campaign (UTC period)",
        note:
          "Not available by campaign: the campaign that was active when a lesson was first credited is not " +
          "stored, so a verified count cannot be produced. Player video finishes are reported separately " +
          "on the Brand Analytics page and are not completions.",
      },
      {
        key: "qualification",
        label: "Checkpoint qualification",
        count: null,
        unit: "learners",
        basis: "LessonQualification.qualifiedAt (UTC)",
        note: "Not available by campaign: a qualification is recorded against a lesson, not a campaign.",
      },
      {
        key: "merchantHandoff",
        label: "Merchant handoff",
        count: handoff,
        unit: "events",
        basis: "CommerceClickAttribution.createdAt (UTC)",
        note: `Clicks attributed to this brand${campaignId ? " that entered through this campaign" : ""}. Events, not people.`,
      },
      {
        key: "attributedOrder",
        label: "Attributed order",
        count: orders,
        unit: "orders",
        basis: ordersBasis,
        note: "Orders linked to a SQRATCH click. Any payment status. Order creation is not payment.",
      },
      {
        key: "attributedOrderNetPositive",
        label: "Attributed order with positive current net value",
        count: orders2,
        unit: "orders",
        basis: ordersBasis,
        note: "Paid, partly paid or partly refunded orders whose current net value is above zero. Counts orders, not money.",
      },
    ];
  }

  const { creatorProfileId } = scope;
  const requestedExperienceId = scope.experienceId?.trim() || null;
  const [profile, owned] = await Promise.all([
    db.creatorProfile.findUnique({ where: { id: creatorProfileId }, select: { userId: true } }),
    db.experience.findMany({ where: { creatorId: creatorProfileId }, select: { id: true } }),
  ]);
  const ownedIds = owned.map((row) => row.id);
  if (requestedExperienceId && !ownedIds.includes(requestedExperienceId)) throw new FunnelScopeNotFoundError();
  const ids = requestedExperienceId ? [requestedExperienceId] : ownedIds;
  // The creator's own activity is never learner activity. Anonymous rows
  // (null user) stay in; `userId <> owner` alone would drop them.
  if (!profile) throw new FunnelScopeNotFoundError();
  const ownerUserId = profile.userId;
  const notOwner = [{ userId: null }, { userId: { not: ownerUserId } }];
  const eventWhere = (name: string) => ({ name, createdAt: inRange, experienceId: { in: ids }, OR: notOwner });
  const lessonOfScope = { lesson: { course: { experienceId: { in: ids } } } };
  const attribution = { creatorProfileId, experienceId: { in: ids } };

  const [entry, start, completion, undatedCompletion, qualification, handoff, orders, orders2] = await Promise.all([
    db.analyticsEvent.count({ where: eventWhere("experience_view") }),
    db.analyticsEvent.count({ where: eventWhere("lesson_started") }),
    db.lessonProgress.count({
      where: { isCompleted: true, completedAt: inRange, ...lessonOfScope, OR: notOwner },
    }),
    db.lessonProgress.count({
      where: { isCompleted: true, completedAt: null, ...lessonOfScope, OR: notOwner },
    }),
    db.lessonQualification.count({
      where: { qualifiedAt: inRange, ...lessonOfScope, userId: { not: ownerUserId } },
    }),
    db.commerceClickAttribution.count({ where: { experienceId: { in: ids }, createdAt: inRange } }),
    db.commerceOrder.count({ where: { AND: [orderDate, { attribution: { is: attribution } }] } }),
    db.commerceOrder.count({
      where: { ...netPositive, AND: [orderDate, { attribution: { is: attribution } }] },
    }),
  ]);

  return [
    {
      key: "entry",
      label: "Entry (experience views)",
      count: entry,
      unit: "events",
      basis: EVENT_BASIS,
      note: EVENT_NOTE,
    },
    {
      key: "unlock",
      label: "Unlock",
      count: null,
      unit: "unlocks",
      basis: "CampaignUnlock.createdAt (UTC)",
      note: "Not available by experience: an unlock belongs to a campaign, and a campaign can include other creators' experiences.",
    },
    { key: "lessonStart", label: "Lesson start", count: start, unit: "events", basis: EVENT_BASIS, note: EVENT_NOTE },
    {
      key: "lessonCompletion",
      label: "Lesson completion",
      count: completion,
      unit: "completions",
      basis: "LessonProgress.completedAt (UTC)",
      note:
        `One per signed-in learner or guest session and lesson, dated by when it was first completed. ` +
        `${undatedCompletion} earlier completion${undatedCompletion === 1 ? " has" : "s have"} no recorded date and ${
          undatedCompletion === 1 ? "is" : "are"
        } not counted in any period.`,
    },
    {
      key: "qualification",
      label: "Checkpoint qualification",
      count: qualification,
      unit: "learners",
      basis: "LessonQualification.qualifiedAt (UTC)",
      note: "One per learner and lesson. Only qualifications recorded since checkpoints began are counted.",
    },
    {
      key: "merchantHandoff",
      label: "Merchant handoff",
      count: handoff,
      unit: "events",
      basis: "CommerceClickAttribution.createdAt (UTC)",
      note: "Clicks from your experiences. Events, not people.",
    },
    {
      key: "attributedOrder",
      label: "Attributed order",
      count: orders,
      unit: "orders",
      basis: ordersBasis,
      note: "Orders linked to a SQRATCH click from your experiences. Any payment status. Order creation is not payment.",
    },
    {
      key: "attributedOrderNetPositive",
      label: "Attributed order with positive current net value",
      count: orders2,
      unit: "orders",
      basis: ordersBasis,
      note: "Paid, partly paid or partly refunded orders whose current net value is above zero. Counts orders, not money.",
    },
  ];
}

const UNITS = new Set<string>(["events", "unlocks", "learners", "orders"]);

/** Validates a server-sent stage list. `null` when malformed, so a page shows its failure state instead of wrong figures. */
export function parseFunnelStages(value: unknown): FunnelStage[] | null {
  if (!Array.isArray(value)) return null;
  const stages: FunnelStage[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const row = item as Record<string, unknown>;
    if (typeof row.key !== "string" || typeof row.label !== "string" || typeof row.basis !== "string") return null;
    if (typeof row.unit !== "string" || !UNITS.has(row.unit)) return null;
    if (row.count !== null && !(typeof row.count === "number" && Number.isFinite(row.count))) return null;
    if (row.note !== undefined && typeof row.note !== "string") return null;
    stages.push(row as unknown as FunnelStage);
  }
  return stages;
}
