import { Prisma, PointReason, PointSourceType, PointTransactionType } from "@prisma/client";
import prisma from "@/lib/prisma";

type PointDbClient = Prisma.TransactionClient | typeof prisma;

/**
 * Internal sentinel used to unwind a self-opened transaction when a ledger row
 * collides on a unique constraint (idempotency). Never leaks to callers — it is
 * translated into `{ applied: false, reason: "DUPLICATE" }`.
 */
class DuplicateLedgerRace extends Error {
  constructor() {
    super("DUPLICATE_LEDGER_RACE");
    this.name = "DuplicateLedgerRace";
  }
}

function isBaseClient(client: PointDbClient): client is typeof prisma {
  return typeof (client as typeof prisma).$transaction === "function";
}

// ---------------------------------------------------------------------------
// Pure balance math — exported for unit testing without a database.
// ---------------------------------------------------------------------------

export type PointLedgerType = "EARN" | "SPEND" | "REFUND" | "ADJUSTMENT";

export interface LedgerDeltas {
  /** Signed value written to PointTransaction.points. */
  ledgerPoints: number;
  /** Change to spendablePoints (can be negative). */
  dSpendable: number;
  /** Change to lifetimeEarnedPoints (never negative). */
  dLifetimeEarned: number;
  /** Change to lifetimeSpentPoints (never negative). */
  dLifetimeSpent: number;
  /** Change to lifetimeRefundedPoints (never negative). */
  dLifetimeRefunded: number;
}

export type ComputeLedgerDeltasResult =
  | { ok: true; deltas: LedgerDeltas }
  | { ok: false; error: string };

/**
 * Pure function: given a ledger event type and a points value, compute how the
 * aggregate account fields should move. Enforces sign rules per type.
 *
 * - EARN:   points must be a positive integer. Raises spendable + lifetime earned.
 * - REFUND: points must be a positive integer. Raises spendable + lifetime refunded.
 *           Does NOT raise lifetime earned.
 * - SPEND:  accepts a positive cost OR a negative value; normalised to a negative
 *           ledger row. Lowers spendable, raises lifetime spent.
 * - ADJUSTMENT: signed correction. Raises/lowers spendable only, unless
 *           `countsAsLifetimeEarned` is set (positive adjustments only).
 */
export function computeLedgerDeltas(
  type: PointLedgerType,
  points: number,
  options: { countsAsLifetimeEarned?: boolean } = {},
): ComputeLedgerDeltasResult {
  if (!Number.isInteger(points)) {
    return { ok: false, error: "points must be an integer" };
  }

  switch (type) {
    case "EARN": {
      if (points <= 0) return { ok: false, error: "EARN points must be positive" };
      return {
        ok: true,
        deltas: {
          ledgerPoints: points,
          dSpendable: points,
          dLifetimeEarned: points,
          dLifetimeSpent: 0,
          dLifetimeRefunded: 0,
        },
      };
    }
    case "REFUND": {
      if (points <= 0) return { ok: false, error: "REFUND points must be positive" };
      return {
        ok: true,
        deltas: {
          ledgerPoints: points,
          dSpendable: points,
          dLifetimeEarned: 0,
          dLifetimeSpent: 0,
          dLifetimeRefunded: points,
        },
      };
    }
    case "SPEND": {
      const magnitude = Math.abs(points);
      if (magnitude <= 0) return { ok: false, error: "SPEND points must be non-zero" };
      return {
        ok: true,
        deltas: {
          ledgerPoints: -magnitude,
          dSpendable: -magnitude,
          dLifetimeEarned: 0,
          dLifetimeSpent: magnitude,
          dLifetimeRefunded: 0,
        },
      };
    }
    case "ADJUSTMENT": {
      if (points === 0) return { ok: false, error: "ADJUSTMENT points must be non-zero" };
      const countsEarned = points > 0 && Boolean(options.countsAsLifetimeEarned);
      return {
        ok: true,
        deltas: {
          ledgerPoints: points,
          dSpendable: points,
          dLifetimeEarned: countsEarned ? points : 0,
          dLifetimeSpent: 0,
          dLifetimeRefunded: 0,
        },
      };
    }
    default:
      return { ok: false, error: "unknown ledger type" };
  }
}

// ---------------------------------------------------------------------------
// Account provisioning (self-healing).
// ---------------------------------------------------------------------------

export interface UserPointAccountShape {
  userId: string;
  spendablePoints: number;
  lifetimeEarnedPoints: number;
  lifetimeSpentPoints: number;
  lifetimeRefundedPoints: number;
  version: number;
}

/**
 * Derive the full account aggregate for a user directly from the immutable
 * ledger. Spendable is the exhaustive sum of every `PointTransaction.points`
 * row: by construction (see `computeLedgerDeltas`), `dSpendable` always equals
 * `ledgerPoints` for every ledger type (EARN/SPEND/REFUND/ADJUSTMENT), so the
 * signed sum of all rows for a user is always exactly their spendable balance.
 *
 * Lifetime totals are classified by (reason, type) together, never by reason
 * alone — `type` is what carries the actual ledger semantics:
 *   earned   = EARN-type QR_SCAN / BONUS / REFERRAL rows. Lesson and course
 *              completion rewards are recorded with reason=BONUS (see
 *              `awardLessonCompletionPoints` / `awardCourseCompletionPoints`),
 *              so they are included here — this matches the totals
 *              `getUserPointsOverview` computes via its own (sourceType-based)
 *              bucketing for the same underlying rows.
 *   spent    = SPEND-type COMMERCE_REWARD_REDEMPTION rows (ABS).
 *   refunded = REFUND-type COMMERCE_REWARD_REFUND rows.
 *   ADJUSTMENT rows are never classified into any lifetime bucket here — an
 *   adjustment's intended lifetime effect (if any) isn't durably stored on
 *   the row in a reconstructable way, so it must never be guessed. It still
 *   contributes to `spendable`, since every row does.
 */
async function deriveAccountFromLedger(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<{ spendable: number; earned: number; spent: number; refunded: number }> {
  const grouped = await tx.pointTransaction.groupBy({
    by: ["reason", "type"],
    where: { userId },
    _sum: { points: true },
  });

  let spendable = 0;
  let earned = 0;
  let spent = 0;
  let refunded = 0;
  for (const row of grouped) {
    const sum = row._sum.points ?? 0;
    spendable += sum;

    if (row.type === "EARN") {
      if (
        (row.reason === "QR_SCAN" || row.reason === "BONUS" || row.reason === "REFERRAL") &&
        sum > 0
      ) {
        earned += sum;
      }
    } else if (row.type === "SPEND") {
      if (row.reason === "COMMERCE_REWARD_REDEMPTION" && sum < 0) {
        spent += Math.abs(sum);
      }
    } else if (row.type === "REFUND") {
      if (row.reason === "COMMERCE_REWARD_REFUND" && sum > 0) {
        refunded += sum;
      }
    }
    // ADJUSTMENT: already folded into `spendable` above; intentionally never
    // classified into earned/spent/refunded during reconstruction.
  }
  return { spendable, earned, spent, refunded };
}

/**
 * Fetch the user's point account, creating it if missing. A newly created
 * account is fully self-healed from the immutable ledger (both spendable and
 * lifetime totals) — never from any other source — so a user with no prior
 * ledger history correctly gets a zeroed account.
 *
 * Creation is a single atomic `upsert` keyed on the primary key (`userId`)
 * rather than a create-then-catch-P2002-then-reread. A failed unique-
 * constraint violation can leave a Postgres transaction in an aborted state
 * where a subsequent read in the SAME transaction is unreliable (Postgres
 * rejects further statements until rollback to a savepoint) — `upsert`
 * avoids ever hitting that error path.
 *
 * The `update` clause is a genuine no-op (`version: { increment: 0 }`), NOT
 * an empty object. This was verified empirically against a real Postgres
 * database: an empty `update: {}` reliably throws P2002 under concurrent
 * upserts for the same missing row (5/12 concurrent calls failed in
 * testing) — Prisma appears to require a non-empty SET clause to reliably
 * return the pre-existing row on conflict. `version: { increment: 0 }`
 * forces a real (but value-neutral) UPDATE, which returns the existing row
 * correctly on every conflict. Either way, the existing row's balance
 * fields are always left completely unchanged — this reconstruction's
 * freshly derived values are simply discarded when a concurrent caller
 * already won the race.
 */
async function ensureAccount(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<UserPointAccountShape> {
  const existing = await tx.userPointAccount.findUnique({ where: { userId } });
  if (existing) return existing;

  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { id: true },
  });
  if (!user) {
    throw new Error(`Cannot create point account: user ${userId} not found`);
  }

  const { spendable, earned, spent, refunded } = await deriveAccountFromLedger(tx, userId);

  return tx.userPointAccount.upsert({
    where: { userId },
    update: { version: { increment: 0 } },
    create: {
      userId,
      spendablePoints: spendable,
      lifetimeEarnedPoints: earned,
      lifetimeSpentPoints: spent,
      lifetimeRefundedPoints: refunded,
      version: 0,
    },
  });
}

/**
 * Read the spendable balance from the point-account aggregate. If an older
 * account has not been provisioned yet, this uses the same self-healing path as
 * ledger writes so reward display and redemption share one balance source.
 */
export async function getUserSpendablePointBalance(options: {
  userId: string;
  db?: PointDbClient;
}): Promise<number> {
  const client = options.db ?? prisma;

  if (isBaseClient(client)) {
    const account = await client.$transaction((tx) =>
      ensureAccount(tx, options.userId),
    );
    return account.spendablePoints;
  }

  const account = await ensureAccount(client, options.userId);
  return account.spendablePoints;
}

// ---------------------------------------------------------------------------
// Central ledger event application.
// ---------------------------------------------------------------------------

export interface ApplyPointLedgerEventInput {
  userId: string;
  points: number;
  type: PointLedgerType;
  reason: PointReason;
  sourceType?: PointSourceType | null;
  sourceId?: string | null;
  idempotencyKey?: string | null;
  qrCodeId?: string | null;
  commerceRewardRedemptionId?: string | null;
  metadata?: Prisma.InputJsonValue;
  createdById?: string | null;
  /** For positive ADJUSTMENT only: treat as a true earning that raises lifetime earned. */
  countsAsLifetimeEarned?: boolean;
  db?: PointDbClient;
}

export interface AppliedLedgerTransaction {
  id: string;
  points: number;
  type: PointTransactionType;
  reason: PointReason;
  sourceType: PointSourceType | null;
  balanceAfter: number | null;
  lifetimeEarnedAfter: number | null;
  createdAt: Date;
}

export type ApplyPointLedgerEventResult =
  | {
      applied: true;
      transaction: AppliedLedgerTransaction;
      account: UserPointAccountShape;
    }
  | {
      applied: false;
      reason: "DUPLICATE" | "INSUFFICIENT_POINTS" | "INVALID";
    };

async function runLedgerEvent(
  tx: Prisma.TransactionClient,
  input: ApplyPointLedgerEventInput,
  ownsTransaction: boolean,
): Promise<ApplyPointLedgerEventResult> {
  const computed = computeLedgerDeltas(input.type, input.points, {
    countsAsLifetimeEarned: input.countsAsLifetimeEarned,
  });
  if (!computed.ok) {
    return { applied: false, reason: "INVALID" };
  }
  const deltas = computed.deltas;

  // 1. Idempotency pre-check (the common duplicate path never throws).
  if (input.idempotencyKey) {
    const existing = await tx.pointTransaction.findUnique({
      where: {
        uq_point_tx_user_idempotency_key: {
          userId: input.userId,
          idempotencyKey: input.idempotencyKey,
        },
      },
      select: { id: true },
    });
    if (existing) {
      return { applied: false, reason: "DUPLICATE" };
    }
  }

  const account = await ensureAccount(tx, input.userId);

  // 2. Apply the balance change. Decreases use a conditional update so the
  //    spendable balance can never go negative.
  if (deltas.dSpendable < 0) {
    const magnitude = -deltas.dSpendable;
    const guarded = await tx.userPointAccount.updateMany({
      where: { userId: input.userId, spendablePoints: { gte: magnitude } },
      data: {
        spendablePoints: { decrement: magnitude },
        lifetimeSpentPoints: { increment: deltas.dLifetimeSpent },
        version: { increment: 1 },
      },
    });
    if (guarded.count !== 1) {
      return { applied: false, reason: "INSUFFICIENT_POINTS" };
    }
  } else {
    await tx.userPointAccount.update({
      where: { userId: input.userId },
      data: {
        spendablePoints: { increment: deltas.dSpendable },
        lifetimeEarnedPoints: { increment: deltas.dLifetimeEarned },
        lifetimeRefundedPoints: { increment: deltas.dLifetimeRefunded },
        version: { increment: 1 },
      },
    });
  }

  const newSpendable = account.spendablePoints + deltas.dSpendable;
  const newLifetimeEarned = account.lifetimeEarnedPoints + deltas.dLifetimeEarned;

  // 3. Create the immutable ledger row. Unique constraints are the ultimate
  //    idempotency guard against a concurrent duplicate slipping past step 1.
  let created;
  try {
    created = await tx.pointTransaction.create({
      data: {
        userId: input.userId,
        points: deltas.ledgerPoints,
        reason: input.reason,
        type: input.type,
        sourceType: input.sourceType ?? null,
        sourceId: input.sourceId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        qrCodeId: input.qrCodeId ?? null,
        commerceRewardRedemptionId: input.commerceRewardRedemptionId ?? null,
        metadata: input.metadata,
        balanceAfter: newSpendable,
        lifetimeEarnedAfter: newLifetimeEarned,
        createdById: input.createdById ?? null,
      },
      select: {
        id: true,
        points: true,
        type: true,
        reason: true,
        sourceType: true,
        balanceAfter: true,
        lifetimeEarnedAfter: true,
        createdAt: true,
      },
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      // A duplicate slipped past the pre-check (race, or a historical row whose
      // idempotencyKey has not been backfilled).
      if (ownsTransaction) {
        // Unwind our own transaction and report the duplicate cleanly.
        throw new DuplicateLedgerRace();
      }
      // Caller owns the transaction: propagate so their tx rolls back the
      // balance mutation above. Preserves existing P2002-based exactly-once
      // handling (e.g. reconciliation refunds).
      throw error;
    }
    throw error;
  }

  return {
    applied: true,
    transaction: created,
    account: {
      userId: input.userId,
      spendablePoints: newSpendable,
      lifetimeEarnedPoints: newLifetimeEarned,
      lifetimeSpentPoints: account.lifetimeSpentPoints + deltas.dLifetimeSpent,
      lifetimeRefundedPoints: account.lifetimeRefundedPoints + deltas.dLifetimeRefunded,
      version: account.version + 1,
    },
  };
}

/**
 * Central, atomic, idempotent point mutation. This is the ONLY place that writes
 * both a PointTransaction row and the UserPointAccount aggregate. UserPointAccount
 * is the sole authoritative balance store — never introduce another mirror.
 *
 * - If `db` is a transaction client, the mutation joins that transaction.
 * - Otherwise a transaction is opened internally.
 * - Returns `{ applied: false, reason }` for normal duplicate / insufficient
 *   cases; throws only on unexpected system errors.
 */
export async function applyPointLedgerEvent(
  input: ApplyPointLedgerEventInput,
): Promise<ApplyPointLedgerEventResult> {
  const client = input.db ?? prisma;

  if (isBaseClient(client)) {
    try {
      return await client.$transaction((tx) => runLedgerEvent(tx, input, true));
    } catch (error) {
      if (error instanceof DuplicateLedgerRace) {
        return { applied: false, reason: "DUPLICATE" };
      }
      throw error;
    }
  }

  return runLedgerEvent(client, input, false);
}

// ---------------------------------------------------------------------------
// Domain helpers — all route through applyPointLedgerEvent.
// ---------------------------------------------------------------------------

/**
 * Award exactly 1 point for a QR scan. Idempotent per (userId, qrCodeId).
 * Returns true when a point was newly awarded, false on duplicate/no-op.
 * Preserves the historical boolean contract used by scan + merge routes.
 */
export async function awardQrScanPoint(options: {
  userId: string;
  qrCodeId?: string | null;
  db?: PointDbClient;
}): Promise<boolean> {
  const { userId, qrCodeId, db } = options;
  if (!qrCodeId) {
    return false;
  }

  const result = await applyPointLedgerEvent({
    userId,
    points: 1,
    type: "EARN",
    reason: "QR_SCAN",
    sourceType: "QR_SCAN",
    sourceId: qrCodeId,
    idempotencyKey: `qr-scan:${qrCodeId}`,
    qrCodeId,
    db,
  });

  return result.applied;
}

/**
 * Debit spendable points for a Shopify reward redemption. Does not reduce
 * lifetime earned. Conditional so the balance can never go negative.
 */
export async function debitShopifyRewardPoints(options: {
  userId: string;
  pointsCost: number;
  commerceRewardRedemptionId: string;
  /**
   * Only pass a campaignId that was deterministically resolved (e.g. exactly
   * one unlocked campaign matched the claim request) — never a guess. Stored
   * in the existing `metadata` JSON column so activity history can later
   * show which campaign the redemption was claimed through, without adding
   * a new schema column.
   */
  campaignId?: string | null;
  db?: PointDbClient;
}): Promise<ApplyPointLedgerEventResult> {
  return applyPointLedgerEvent({
    userId: options.userId,
    points: options.pointsCost,
    type: "SPEND",
    reason: "COMMERCE_REWARD_REDEMPTION",
    sourceType: "COMMERCE_REWARD_REDEMPTION",
    sourceId: options.commerceRewardRedemptionId,
    idempotencyKey: `shopify-reward-redemption:${options.commerceRewardRedemptionId}`,
    commerceRewardRedemptionId: options.commerceRewardRedemptionId,
    metadata: options.campaignId ? { campaignId: options.campaignId } : undefined,
    db: options.db,
  });
}

/**
 * Refund spendable points for a reversed Shopify reward. Restores the spendable
 * balance and raises lifetime refunded, but never raises lifetime earned.
 */
export async function refundShopifyRewardPoints(options: {
  userId: string;
  points: number;
  commerceRewardRedemptionId: string;
  /** Same deterministic-only contract as debitShopifyRewardPoints. */
  campaignId?: string | null;
  db?: PointDbClient;
}): Promise<ApplyPointLedgerEventResult> {
  return applyPointLedgerEvent({
    userId: options.userId,
    points: options.points,
    type: "REFUND",
    reason: "COMMERCE_REWARD_REFUND",
    sourceType: "COMMERCE_REWARD_REFUND",
    sourceId: options.commerceRewardRedemptionId,
    idempotencyKey: `shopify-reward-refund:${options.commerceRewardRedemptionId}`,
    commerceRewardRedemptionId: options.commerceRewardRedemptionId,
    metadata: options.campaignId ? { campaignId: options.campaignId } : undefined,
    db: options.db,
  });
}

/**
 * Award a lesson's completion reward once per user per lesson. The reward value
 * is read from the database (never trusted from the client). No-op when the
 * lesson has no reward configured.
 */
export async function awardLessonCompletionPoints(options: {
  userId: string;
  lessonId: string;
  db?: PointDbClient;
}): Promise<ApplyPointLedgerEventResult> {
  const client = options.db ?? prisma;
  const lesson = await client.lesson.findUnique({
    where: { id: options.lessonId },
    select: { completionPointsReward: true, isActive: true, course: { select: { isActive: true, experience: { select: { isActive: true, creator: { select: { userId: true } } } } } } },
  });
  const reward = lesson?.completionPointsReward ?? 0;
  if (reward <= 0 || !lesson?.isActive || !lesson.course.isActive || !lesson.course.experience.isActive || lesson.course.experience.creator.userId === options.userId) {
    return { applied: false, reason: "INVALID" };
  }

  return applyPointLedgerEvent({
    userId: options.userId,
    points: reward,
    type: "EARN",
    reason: "BONUS",
    sourceType: "LESSON_COMPLETION",
    sourceId: options.lessonId,
    idempotencyKey: `lesson-completion:${options.lessonId}`,
    db: options.db,
  });
}

/**
 * Award a course's completion reward once per user per course, but only when the
 * user has completed every active lesson in the course. The reward value is read
 * from the database. No-op for courses with no active lessons or no reward.
 */
export async function awardCourseCompletionPoints(options: {
  userId: string;
  courseId: string;
  db?: PointDbClient;
}): Promise<ApplyPointLedgerEventResult> {
  const client = options.db ?? prisma;

  const course = await client.course.findUnique({
    where: { id: options.courseId },
    select: {
      completionPointsReward: true,
      isActive: true,
      experience: { select: { isActive: true, creator: { select: { userId: true } } } },
      lessons: { where: { isActive: true }, select: { id: true } },
    },
  });

  const reward = course?.completionPointsReward ?? 0;
  const activeLessonIds = course?.lessons.map((lesson) => lesson.id) ?? [];

  if (reward <= 0 || !course?.isActive || !course.experience.isActive || course.experience.creator.userId === options.userId || activeLessonIds.length === 0) {
    return { applied: false, reason: "INVALID" };
  }

  const completedCount = await client.lessonProgress.count({
    where: {
      userId: options.userId,
      isCompleted: true,
      lessonId: { in: activeLessonIds },
    },
  });

  if (completedCount < activeLessonIds.length) {
    return { applied: false, reason: "INVALID" };
  }

  return applyPointLedgerEvent({
    userId: options.userId,
    points: reward,
    type: "EARN",
    reason: "BONUS",
    sourceType: "COURSE_COMPLETION",
    sourceId: options.courseId,
    idempotencyKey: `course-completion:${options.courseId}`,
    db: options.db,
  });
}

// ---------------------------------------------------------------------------
// Points Activity read-model enrichment — pure functions, independently
// testable without a database. `getUserPointsOverview` below does nothing
// but batch-fetch rows and hand them to `buildPointsActivityView`.
// ---------------------------------------------------------------------------

export type CampaignSummary = {
  id: string;
  name: string;
  slug: string;
  brand: { id: string; name: string; slug: string } | null;
};

export type LessonSummary = {
  id: string;
  title: string;
  course: { id: string; title: string };
  experience: { id: string; title: string };
};

export type CourseSummary = {
  id: string;
  title: string;
  experience: { id: string; title: string };
};

export type RedemptionRewardSummary = {
  status: string;
  discountType: "FIXED_AMOUNT" | "PERCENTAGE";
  discountAmountCents: number | null;
  discountPercentageBasisPoints: number | null;
  currencyCode: string;
  offer: { id: string; title: string } | null;
  brand: { id: string; name: string; slug: string } | null;
};

export type RawPointTransactionRow = {
  id: string;
  points: number;
  reason: PointReason;
  type: PointTransactionType;
  sourceType: PointSourceType | null;
  sourceId: string | null;
  commerceRewardRedemptionId: string | null;
  createdAt: Date;
  metadata: Prisma.JsonValue | null;
  qrCode: {
    id: string;
    qrCodeData: string;
    campaign: CampaignSummary | null;
  } | null;
};

export type PointsActivityItem = {
  id: string;
  points: number;
  reason: PointReason;
  type: PointTransactionType;
  sourceType: PointSourceType | null;
  createdAt: Date;
  qrCodeData: string | null;
  campaign: CampaignSummary | null;
  lesson: LessonSummary | null;
  course: CourseSummary | null;
  reward: RedemptionRewardSummary | null;
};

/**
 * Extracts a durable campaignId from a PointTransaction's `metadata` JSON
 * column, tolerating null/malformed/legacy shapes (historical rows predate
 * this field entirely). Never throws.
 */
export function parsePointTransactionMetadata(
  raw: Prisma.JsonValue | null | undefined,
): { campaignId: string | null } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { campaignId: null };
  }
  const obj = raw as Record<string, unknown>;
  const campaignId =
    typeof obj.campaignId === "string" && obj.campaignId.trim()
      ? obj.campaignId
      : null;
  return { campaignId };
}

/**
 * Resolves, per experienceId, the single campaign that experience is
 * attached to — but ONLY when there is exactly one. An experience attached
 * to zero or multiple campaigns has no deterministic campaign and must never
 * have one guessed (e.g. "the first one"); callers get `null` for those.
 */
export function resolveDeterministicCampaignByExperience(
  links: Array<{ experienceId: string; campaign: CampaignSummary }>,
): Map<string, CampaignSummary | null> {
  const byExperience = new Map<string, CampaignSummary[]>();

  for (const link of links) {
    const list = byExperience.get(link.experienceId) ?? [];
    list.push(link.campaign);
    byExperience.set(link.experienceId, list);
  }

  const result = new Map<string, CampaignSummary | null>();
  for (const [experienceId, campaigns] of byExperience) {
    const uniqueIds = new Set(campaigns.map((c) => c.id));
    result.set(experienceId, uniqueIds.size === 1 ? campaigns[0] : null);
  }

  return result;
}

/**
 * Turns raw ledger rows into display-ready activity items, resolving lesson/
 * course/experience/campaign/reward context from pre-batched lookup maps.
 * Pure — no I/O, no database — so it's fully unit-testable and guaranteed
 * not to introduce N+1 queries (all context must already be in the maps).
 *
 * Data-integrity rules enforced here:
 *  - A field is populated ONLY when the caller's lookup maps already prove
 *    it deterministic (e.g. `campaignByExperienceId` only holds an entry
 *    when `resolveDeterministicCampaignByExperience` found exactly one).
 *  - QR identifiers are shown ONLY for QR_SCAN transactions, which carry a
 *    real `qrCodeId` foreign key — never inferred for lesson/course
 *    completions, since no reliable per-completion QR association exists
 *    (a logged-in user's LessonProgress row does not retain the session/QR
 *    that produced it).
 *  - Reward context is resolved by the redemption's own stable
 *    `commerceRewardRedemptionId` FK (predates `sourceType`), so it also
 *    covers historical rows. Reward campaign context is resolved only from
 *    `metadata.campaignId`, which is only ever written when the redemption
 *    request resolved to exactly one unlocked campaign — never guessed.
 *  - Historical rows missing metadata/sourceType simply omit what can't be
 *    resolved; nothing is fabricated and no row is rewritten.
 */
export function buildPointsActivityView(
  transactions: RawPointTransactionRow[],
  context: {
    lessonById: Map<string, LessonSummary>;
    courseById: Map<string, CourseSummary>;
    redemptionById: Map<string, RedemptionRewardSummary>;
    campaignByExperienceId: Map<string, CampaignSummary | null>;
    campaignById: Map<string, CampaignSummary>;
  },
): PointsActivityItem[] {
  return transactions.map((item) => {
    let campaign: CampaignSummary | null = null;
    let lesson: LessonSummary | null = null;
    let course: CourseSummary | null = null;
    let reward: RedemptionRewardSummary | null = null;

    // QR identifiers/campaigns are surfaced ONLY for genuine QR_SCAN rows —
    // explicitly gated on sourceType (not merely "the qrCode relation
    // happens to be present") so a lesson/course/reward row can never pick
    // up a QR/campaign it isn't actually tied to.
    if (item.sourceType === "QR_SCAN") {
      campaign = item.qrCode?.campaign ?? null;
    } else if (item.sourceType === "LESSON_COMPLETION" && item.sourceId) {
      const found = context.lessonById.get(item.sourceId);
      if (found) {
        lesson = found;
        campaign = context.campaignByExperienceId.get(found.experience.id) ?? null;
      }
    } else if (item.sourceType === "COURSE_COMPLETION" && item.sourceId) {
      const found = context.courseById.get(item.sourceId);
      if (found) {
        course = found;
        campaign = context.campaignByExperienceId.get(found.experience.id) ?? null;
      }
    }

    // Keyed off the FK (not sourceType) so historical rows predating
    // sourceType still resolve reward context.
    if (item.commerceRewardRedemptionId) {
      reward = context.redemptionById.get(item.commerceRewardRedemptionId) ?? null;
      const { campaignId } = parsePointTransactionMetadata(item.metadata);
      campaign = campaignId ? context.campaignById.get(campaignId) ?? null : null;
    }

    return {
      id: item.id,
      points: item.points,
      reason: item.reason,
      type: item.type,
      sourceType: item.sourceType,
      createdAt: item.createdAt,
      qrCodeData:
        item.sourceType === "QR_SCAN" ? item.qrCode?.qrCodeData ?? null : null,
      campaign,
      lesson,
      course,
      reward,
    };
  });
}

// ---------------------------------------------------------------------------
// Read model for the dashboard.
// ---------------------------------------------------------------------------

import { POINTS_ACTIVITY_PAGE_SIZE } from "@/lib/points-activity-page-size";
export { POINTS_ACTIVITY_PAGE_SIZE };

export class InvalidPointsCursorError extends Error {}

/** A cursor is an owned transaction id; its immutable date and id form the seek boundary. */
export async function getUserPointsActivity(userId: string, cursor?: string | null) {
  if (cursor && !/^[A-Za-z0-9_-]{1,128}$/.test(cursor)) throw new InvalidPointsCursorError();
  const boundary = cursor
    ? await prisma.pointTransaction.findFirst({ where: { id: cursor, userId }, select: { id: true, createdAt: true } })
    : null;
  if (cursor && !boundary) throw new InvalidPointsCursorError();

  const rows = await prisma.pointTransaction.findMany({
    where: {
      userId,
      ...(boundary ? { OR: [
        { createdAt: { lt: boundary.createdAt } },
        { createdAt: boundary.createdAt, id: { lt: boundary.id } },
      ] } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: POINTS_ACTIVITY_PAGE_SIZE + 1,
        select: {
          id: true,
          points: true,
          reason: true,
          type: true,
          sourceType: true,
          sourceId: true,
          commerceRewardRedemptionId: true,
          metadata: true,
          createdAt: true,
          qrCode: {
            select: {
              id: true,
              qrCodeData: true,
              campaign: {
                select: {
                  id: true,
                  name: true,
                  slug: true,
                  brand: { select: { id: true, name: true, slug: true } },
                },
              },
            },
          },
        },
  });
  const hasNextPage = rows.length > POINTS_ACTIVITY_PAGE_SIZE;
  const transactions = rows.slice(0, POINTS_ACTIVITY_PAGE_SIZE);
  // ---- Batch-resolve lesson / course / experience / campaign / reward
  // context for the fetched page of transactions. Every lookup below is a
  // single batched query keyed by the distinct ids collected from
  // `transactions` — never one query per row.
  const lessonIds = Array.from(
    new Set(
      transactions
        .filter((t) => t.sourceType === "LESSON_COMPLETION" && t.sourceId)
        .map((t) => t.sourceId as string),
    ),
  );
  const courseIdsFromCompletion = Array.from(
    new Set(
      transactions
        .filter((t) => t.sourceType === "COURSE_COMPLETION" && t.sourceId)
        .map((t) => t.sourceId as string),
    ),
  );
  const redemptionIds = Array.from(
    new Set(
      transactions
        .filter((t) => t.commerceRewardRedemptionId)
        .map((t) => t.commerceRewardRedemptionId as string),
    ),
  );
  const metadataCampaignIds = Array.from(
    new Set(
      transactions
        .map((t) => parsePointTransactionMetadata(t.metadata).campaignId)
        .filter((id): id is string => Boolean(id)),
    ),
  );

  const [lessons, coursesFromCompletion, redemptions] = await Promise.all([
    lessonIds.length
      ? prisma.lesson.findMany({
          where: { id: { in: lessonIds } },
          select: {
            id: true,
            title: true,
            course: {
              select: {
                id: true,
                title: true,
                experience: { select: { id: true, title: true } },
              },
            },
          },
        })
      : Promise.resolve([]),
    courseIdsFromCompletion.length
      ? prisma.course.findMany({
          where: { id: { in: courseIdsFromCompletion } },
          select: {
            id: true,
            title: true,
            experience: { select: { id: true, title: true } },
          },
        })
      : Promise.resolve([]),
    redemptionIds.length
      ? prisma.commerceRewardRedemption.findMany({
          where: { id: { in: redemptionIds } },
          select: {
            id: true,
            status: true,
            discountType: true,
            discountAmountCents: true,
            discountPercentageBasisPoints: true,
            currencyCode: true,
            offer: { select: { id: true, title: true } },
            brand: { select: { id: true, name: true, slug: true } },
          },
        })
      : Promise.resolve([]),
  ]);

  const lessonById = new Map<string, LessonSummary>(
    lessons.map((l) => [
      l.id,
      { id: l.id, title: l.title, course: l.course, experience: l.course.experience },
    ]),
  );
  const courseById = new Map<string, CourseSummary>(
    coursesFromCompletion.map((c) => [
      c.id,
      { id: c.id, title: c.title, experience: c.experience },
    ]),
  );
  const redemptionById = new Map<string, RedemptionRewardSummary>(
    redemptions.map((r) => [
      r.id,
      {
        status: r.status,
        discountType: r.discountType,
        discountAmountCents: r.discountAmountCents,
        discountPercentageBasisPoints: r.discountPercentageBasisPoints,
        currencyCode: r.currencyCode,
        offer: r.offer,
        brand: r.brand,
      },
    ]),
  );

  // Campaigns referenced deterministically by redemption metadata.
  const metadataCampaigns = metadataCampaignIds.length
    ? await prisma.campaign.findMany({
        where: { id: { in: metadataCampaignIds } },
        select: {
          id: true,
          name: true,
          slug: true,
          brand: { select: { id: true, name: true, slug: true } },
        },
      })
    : [];
  const campaignById = new Map<string, CampaignSummary>(
    metadataCampaigns.map((c) => [c.id, c]),
  );

  // Campaigns for lesson/course completions, resolved via the experience's
  // CURRENT CampaignExperience links — deterministic only when an
  // experience has exactly one. Never "the first of several".
  const experienceIds = Array.from(
    new Set([
      ...lessons.map((l) => l.course.experience.id),
      ...coursesFromCompletion.map((c) => c.experience.id),
    ]),
  );
  const campaignExperienceLinks = experienceIds.length
    ? await prisma.campaignExperience.findMany({
        where: { experienceId: { in: experienceIds } },
        select: {
          experienceId: true,
          campaign: {
            select: {
              id: true,
              name: true,
              slug: true,
              brand: { select: { id: true, name: true, slug: true } },
            },
          },
        },
      })
    : [];
  const campaignByExperienceId = resolveDeterministicCampaignByExperience(
    campaignExperienceLinks,
  );

  const enrichedTransactions = buildPointsActivityView(transactions, {
    lessonById,
    courseById,
    redemptionById,
    campaignByExperienceId,
    campaignById,
  });

  return {
    transactions: enrichedTransactions,
    nextCursor: hasNextPage ? transactions.at(-1)?.id ?? null : null,
  };
}

export async function getUserPointsOverview(userId: string) {
  const [user, account, sourceTotals, reasonTotalsForNullSource, transactionCount, activity] =
    await Promise.all([
      prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true },
      }),
      prisma.userPointAccount.findUnique({ where: { userId } }),
      prisma.pointTransaction.groupBy({
        by: ["sourceType"],
        where: { userId },
        _sum: { points: true },
      }),
      // Historical rows created before sourceType existed fall back to reason.
      prisma.pointTransaction.groupBy({
        by: ["reason"],
        where: { userId, sourceType: null },
        _sum: { points: true },
      }),
      prisma.pointTransaction.count({ where: { userId } }),
      getUserPointsActivity(userId),
    ]);

  if (!user) {
    return null;
  }


  const bucket = {
    qrPoints: 0,
    bonusPoints: 0,
    referralPoints: 0,
    lessonCompletionPoints: 0,
    courseCompletionPoints: 0,
    shopifyRewardSpentPoints: 0,
    shopifyRewardRefundedPoints: 0,
  };

  const addToBucket = (sourceType: PointSourceType | null, reason: PointReason | null, sum: number) => {
    const key = sourceType ?? reason;
    switch (key) {
      case "QR_SCAN":
        bucket.qrPoints += Math.max(0, sum);
        break;
      case "BONUS":
        bucket.bonusPoints += Math.max(0, sum);
        break;
      case "REFERRAL":
        bucket.referralPoints += Math.max(0, sum);
        break;
      case "LESSON_COMPLETION":
        bucket.lessonCompletionPoints += Math.max(0, sum);
        break;
      case "COURSE_COMPLETION":
        bucket.courseCompletionPoints += Math.max(0, sum);
        break;
      case "COMMERCE_REWARD_REDEMPTION":
        bucket.shopifyRewardSpentPoints += Math.abs(Math.min(0, sum));
        break;
      case "COMMERCE_REWARD_REFUND":
        bucket.shopifyRewardRefundedPoints += Math.max(0, sum);
        break;
    }
  };

  // Exhaustive sum of every PointTransaction row for this user — used only
  // as the missing-account fallback below. By construction (see
  // `computeLedgerDeltas`), the signed sum of all ledger rows for a user
  // always equals their spendable balance.
  let ledgerSpendableTotal = 0;
  for (const row of sourceTotals) {
    if (row.sourceType === null) continue; // handled via reason fallback below
    ledgerSpendableTotal += row._sum.points ?? 0;
    addToBucket(row.sourceType, null, row._sum.points ?? 0);
  }
  for (const row of reasonTotalsForNullSource) {
    ledgerSpendableTotal += row._sum.points ?? 0;
    addToBucket(null, row.reason, row._sum.points ?? 0);
  }

  // Prefer the aggregate account (the authoritative source); fall back to the
  // ledger-derived total only when the account row itself is missing.
  const spendablePoints = account?.spendablePoints ?? ledgerSpendableTotal;
  const lifetimeEarnedPoints =
    account?.lifetimeEarnedPoints ??
    bucket.qrPoints + bucket.bonusPoints + bucket.referralPoints +
      bucket.lessonCompletionPoints + bucket.courseCompletionPoints;
  const lifetimeSpentPoints = account?.lifetimeSpentPoints ?? bucket.shopifyRewardSpentPoints;
  const lifetimeRefundedPoints =
    account?.lifetimeRefundedPoints ?? bucket.shopifyRewardRefundedPoints;

  return {
    user,
    totals: {
      currentPoints: spendablePoints,
      spendablePoints,
      lifetimeEarnedPoints,
      lifetimeSpentPoints,
      lifetimeRefundedPoints,
      transactionCount,
      qrPoints: bucket.qrPoints,
      bonusPoints: bucket.bonusPoints,
      referralPoints: bucket.referralPoints,
      lessonCompletionPoints: bucket.lessonCompletionPoints,
      courseCompletionPoints: bucket.courseCompletionPoints,
      shopifyRewardSpentPoints: bucket.shopifyRewardSpentPoints,
      shopifyRewardRefundedPoints: bucket.shopifyRewardRefundedPoints,
    },
    transactions: activity.transactions,
    nextCursor: activity.nextCursor,
  };
}
