import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { awardQrScanPoint } from "@/lib/points";
import { settleOutstandingLearningAwards } from "@/lib/learning-awards";
import { redeemQrCodeForUser } from "@/lib/qr-redemption";
import { raiseLessonProgress } from "@/lib/lesson-progress";
import { isValidSessionId } from "@/lib/session-id";

export type TransferStatus = "complete" | "retry_required";

export type AnonymousTransferResult = {
  status: TransferStatus;
  mergedLessons: number;
  mergedUnlocks: number;
  /** Number of point awards newly applied by this call (QR, lesson or course). */
  pointsAwarded: number;
};

type Tx = Prisma.TransactionClient;

/**
 * Moves anonymous (cookie-keyed) progress and unlocks to a signed-in account,
 * and settles any completion rewards the account has earned but not yet been
 * paid. It is used by BOTH email verification and sign-in.
 *
 * Properties the callers rely on:
 *  - Idempotent and safe to run concurrently: every anonymous row is claimed
 *    under a row lock inside its own transaction, so exactly one caller moves it.
 *  - Only rows it claimed are removed. Rows written after the initial read stay
 *    in place and move on the next call.
 *  - A failure never loses anything: the failing unit rolls back (its anonymous
 *    row stays), the rest continue, and the result is `retry_required`. The
 *    durable state is simply the remaining anonymous rows plus the committed
 *    account rows, so a later call finishes the work without any consumed
 *    verification code.
 *  - Point awards keep their existing ledger idempotency keys. Owner,
 *    inactive-content and unpublished-experience restrictions are enforced by
 *    the award helpers in `points.ts`.
 *  - `unlockKeys` and `sessionId` must come from the caller's own cookies,
 *    never from a request body.
 */
export async function transferAnonymousState(input: {
  userId: string;
  userEmail?: string | null;
  sessionId?: string | null;
  unlockKeys?: readonly string[];
}): Promise<AnonymousTransferResult> {
  const { userId, userEmail } = input;
  const sessionId = isValidSessionId(input.sessionId) ? input.sessionId : null;
  const candidateUnlockKeys = [
    ...new Set([...(sessionId ? [sessionId] : []), ...(input.unlockKeys ?? [])]),
  ].filter(isValidSessionId);

  const result: AnonymousTransferResult = {
    status: "complete",
    mergedLessons: 0,
    mergedUnlocks: 0,
    pointsAwarded: 0,
  };
  const fail = (scope: string, error: unknown) => {
    result.status = "retry_required";
    const code = error instanceof Prisma.PrismaClientKnownRequestError ? error.code : undefined;
    // Conflicts and timeouts (P2002, P2034, P2028) are expected under
    // concurrency and heal on the next call; anything else deserves attention.
    const expected = code === "P2002" || code === "P2034" || code === "P2028";
    (expected ? console.warn : console.error)("[anonymous-transfer] step failed; retry required", { scope, code });
  };

  // Bind the session before moving any rows. A partial transfer can be retried
  // by its claimant, but a later account on the same browser cannot take it over.
  async function claimSession(id: string) {
    const result = await prisma.userSession.updateMany({
      where: { id, OR: [{ userId: null }, { userId }] },
      data: { userId, lastSeenAt: new Date() },
    });
    return result.count > 0;
  }

  let claimedSession = false;
  if (sessionId) {
    try {
      claimedSession = await claimSession(sessionId);
    } catch (error) {
      fail("session-link", error);
    }
  }

  if (sessionId && claimedSession) {
    try {
      const rows = await prisma.lessonProgress.findMany({
        where: { sessionId },
        select: { id: true },
        orderBy: { updatedAt: "desc" },
      });
      for (const row of rows) {
        try {
          const moved = await prisma.$transaction((tx) =>
            moveLessonProgressRow(tx, { rowId: row.id, sessionId, userId }),
          );
          if (moved) result.mergedLessons += 1;
        } catch (error) {
          fail("lesson", error);
        }
      }
    } catch (error) {
      fail("lessons", error);
    }
  }

  for (const key of candidateUnlockKeys) {
    try {
      if (key === sessionId) {
        if (!claimedSession) continue;
      } else if (!await claimSession(key)) {
        // Legacy unlock keys may predate UserSession. An existing session linked
        // to someone else can never be treated as one of those legacy keys.
        if (await prisma.userSession.findUnique({ where: { id: key }, select: { id: true } })) continue;
      }
      const unlocks = await prisma.campaignUnlock.findMany({
        where: { anonKey: key, userId: null },
        select: { id: true },
        orderBy: { createdAt: "asc" },
      });
      for (const unlock of unlocks) {
        try {
          const outcome = await prisma.$transaction((tx) =>
            moveUnlock(tx, { unlockId: unlock.id, userId, userEmail }),
          );
          if (outcome.merged) result.mergedUnlocks += 1;
          if (outcome.pointAwarded) result.pointsAwarded += 1;
        } catch (error) {
          fail("unlock", error);
        }
      }
    } catch (error) {
      fail("unlocks", error);
    }
  }

  try {
    result.pointsAwarded += await settleOutstandingCompletionAwards(userId, (error) =>
      fail("award", error),
    );
  } catch (error) {
    fail("settle", error);
  }

  return result;
}

/**
 * Claims one anonymous progress row under a row lock and folds it into the
 * account's row with raise-only writes. The lock also guarantees the values
 * read are the latest committed ones, so a concurrent anonymous save is never
 * lost by a stale read.
 */
async function moveLessonProgressRow(
  tx: Tx,
  { rowId, sessionId, userId }: { rowId: string; sessionId: string; userId: string },
): Promise<boolean> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "LessonProgress"
    WHERE id = ${rowId} AND "sessionId" = ${sessionId} FOR UPDATE`;
  if (!locked[0]) return false; // Already claimed by a concurrent transfer.
  // Read AFTER taking the lock: the row cannot change now, so these are the
  // latest committed values and a concurrent anonymous save is never lost.
  const row = await tx.lessonProgress.findUniqueOrThrow({
    where: { id: rowId },
    select: { lessonId: true, lastPositionSeconds: true, isCompleted: true, completedAt: true },
  });

  await tx.lessonProgress.delete({ where: { id: rowId } });
  await raiseLessonProgress(tx, { userId }, row);
  return true;
}

/**
 * Moves one anonymous campaign unlock to the account. The unlock row is locked
 * first so a concurrent transfer cannot convert it and then have this one
 * delete the converted row. Behavior otherwise matches the previous per-route
 * logic: a code already redeemed by someone else drops the anonymous unlock; an
 * existing account unlock absorbs it.
 */
async function moveUnlock(
  tx: Tx,
  { unlockId, userId, userEmail }: { unlockId: string; userId: string; userEmail?: string | null },
): Promise<{ merged: boolean; pointAwarded: boolean }> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "CampaignUnlock"
    WHERE id = ${unlockId} AND "userId" IS NULL FOR UPDATE`;
  if (!locked[0]) return { merged: false, pointAwarded: false };
  const unlock = await tx.campaignUnlock.findUniqueOrThrow({
    where: { id: unlockId },
    select: { campaignId: true, qrCodeId: true },
  });

  const existingUserUnlock = await tx.campaignUnlock.findFirst({
    where: { campaignId: unlock.campaignId, userId },
    select: { id: true },
  });

  if (existingUserUnlock) {
    let pointAwarded = false;
    if (unlock.qrCodeId) {
      const redemption = await redeemQrCodeForUser({
        qrCodeId: unlock.qrCodeId,
        userId,
        userEmail,
        db: tx,
        honorExistingAnonymousUnlock: true,
      });
      if (redemption.redeemed) {
        pointAwarded = await awardQrPointOnce(tx, userId, unlock.qrCodeId);
      }
    }
    await tx.campaignUnlock.delete({ where: { id: unlockId } });
    return { merged: false, pointAwarded };
  }

  if (unlock.qrCodeId) {
    const redemption = await redeemQrCodeForUser({
      qrCodeId: unlock.qrCodeId,
      userId,
      userEmail,
      db: tx,
      honorExistingAnonymousUnlock: true,
    });
    if (!redemption.redeemed) {
      await tx.campaignUnlock.delete({ where: { id: unlockId } });
      return { merged: false, pointAwarded: false };
    }
  }

  await tx.campaignUnlock.update({ where: { id: unlockId }, data: { userId } });
  const pointAwarded = unlock.qrCodeId
    ? await awardQrPointOnce(tx, userId, unlock.qrCodeId)
    : false;
  return { merged: true, pointAwarded };
}

/**
 * Historical ledger rows can predate idempotency keys. They slip past the key
 * pre-check in `applyPointLedgerEvent` and then violate
 * `@@unique([userId, qrCodeId])` on every retry, so treat an existing row for
 * the same user and code as "already awarded".
 */
async function awardQrPointOnce(tx: Tx, userId: string, qrCodeId: string): Promise<boolean> {
  const existing = await tx.pointTransaction.findFirst({
    where: { userId, qrCodeId },
    select: { id: true },
  });
  if (existing) return false;
  return awardQrScanPoint({ userId, qrCodeId, db: tx });
}

/**
 * Pays completion rewards the account has earned but not been paid (LEGACY lessons
 * from `isCompleted`, CHECKPOINT lessons from qualifications). The rules live in
 * `learning-awards.ts`; this name is kept for the sign-in and verification callers.
 */
export const settleOutstandingCompletionAwards = settleOutstandingLearningAwards;
