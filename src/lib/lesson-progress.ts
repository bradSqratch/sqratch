import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";

type Db = Prisma.TransactionClient | typeof prisma;

export type LessonProgressOwner = { userId: string } | { sessionId: string };

export type LessonProgressSnapshot = {
  lessonId: string;
  lastPositionSeconds: number;
  isCompleted: boolean;
  completedAt: Date | null;
  updatedAt: Date;
};

const SNAPSHOT_SELECT = {
  lessonId: true,
  lastPositionSeconds: true,
  isCompleted: true,
  completedAt: true,
  updatedAt: true,
} as const;

function ownerWhere(owner: LessonProgressOwner, lessonId: string) {
  return "userId" in owner
    ? { userId: owner.userId, lessonId }
    : { sessionId: owner.sessionId, lessonId };
}

/** Serialize checkpoint video-end events for one member/lesson or guest session. */
export async function lockPlaybackAnalytics(tx: Prisma.TransactionClient, owner: LessonProgressOwner, lessonId: string) {
  if ("userId" in owner) {
    const { userId } = owner;
    await tx.$queryRaw`SELECT id FROM "LessonProgress" WHERE "userId" = ${userId} AND "lessonId" = ${lessonId} FOR UPDATE`;
  } else {
    const { sessionId } = owner;
    await tx.$queryRaw`SELECT id FROM "UserSession" WHERE id = ${sessionId} FOR UPDATE`;
  }
}

/**
 * Raise-only progress write.
 *
 * Every statement here can only move a row forward: the position never
 * decreases and `isCompleted` never goes from true to false. Because each
 * statement is conditional and atomic, two concurrent writers (a progress save
 * and an anonymous transfer, or two transfers) cannot lose each other's update,
 * which a read-then-write `max()` cannot guarantee.
 *
 * `completedAt` is written exactly once, by the statement that flips
 * `isCompleted` from false to true (that statement's `isCompleted: false`
 * condition makes it set-once under concurrency). A sign-in transfer passes the
 * anonymous row's own `completedAt`; the earliest KNOWN time wins, and a row with
 * no recorded time is never given a made-up one.
 */
export type RaisedLessonProgress = LessonProgressSnapshot & {
  /**
   * True only for the write that made the row complete: either it inserted the row already
   * completed (first write for this owner and lesson) or its conditional update flipped
   * `isCompleted` from false to true. Both statements are atomic, so under concurrency exactly one
   * writer sees true. A replay, a later tick or a stale retry sees false.
   */
  completedNow: boolean;
};

export async function raiseLessonProgress(
  db: Db,
  owner: LessonProgressOwner,
  input: { lessonId: string; lastPositionSeconds: number; isCompleted: boolean; completedAt?: Date | null },
): Promise<RaisedLessonProgress> {
  const position = Math.max(0, Math.floor(Number.isFinite(input.lastPositionSeconds) ? input.lastPositionSeconds : 0));
  const where = ownerWhere(owner, input.lessonId);
  // A transfer carries the source row's time (possibly null = unknown); a fresh save is "now".
  const completionTime = (): Date | null =>
    input.isCompleted ? (input.completedAt === undefined ? new Date() : input.completedAt) : null;

  let completedNow = false;
  const created = await db.lessonProgress.createMany({
    data: [{ ...where, lastPositionSeconds: position, isCompleted: input.isCompleted, completedAt: completionTime() }],
    skipDuplicates: true,
  });
  if (input.isCompleted && created.count > 0) completedNow = true;
  if (position > 0) {
    await db.lessonProgress.updateMany({
      where: { ...where, lastPositionSeconds: { lt: position } },
      data: { lastPositionSeconds: position },
    });
  }
  if (input.isCompleted) {
    // The `isCompleted: false` condition is what makes completedAt set-once.
    const flipped = await db.lessonProgress.updateMany({
      where: { ...where, isCompleted: false },
      data: { isCompleted: true, completedAt: completionTime() },
    });
    if (flipped.count > 0) completedNow = true;
    // Transfer only: if the existing row has a LATER known time, take the earlier one. A row
    // whose time is unknown (completed before the column existed) stays unknown: a later
    // anonymous completion must not give it a made-up date.
    if (input.completedAt) {
      await db.lessonProgress.updateMany({
        where: { ...where, isCompleted: true, completedAt: { gt: input.completedAt } },
        data: { completedAt: input.completedAt },
      });
    }
  }

  const row = await db.lessonProgress.findFirst({ where, select: SNAPSHOT_SELECT });
  if (row) return { ...row, completedNow };

  // Only an anonymous row can vanish here: a concurrent sign-in transfer claimed
  // and deleted it after the create above, so the conditional updates above hit
  // nothing. Recreate it with this write's values; the next transfer moves it.
  // Never report a save that was not stored.
  if ("sessionId" in owner) {
    const recreatedRow = await db.lessonProgress.createMany({
      data: [{ ...where, lastPositionSeconds: position, isCompleted: input.isCompleted, completedAt: completionTime() }],
      skipDuplicates: true,
    });
    const recreated = await db.lessonProgress.findFirst({ where, select: SNAPSHOT_SELECT });
    if (recreated) return { ...recreated, completedNow: completedNow || (input.isCompleted && recreatedRow.count > 0) };
  }
  throw new Error("Lesson progress could not be saved.");
}

export type LessonEventName = "lesson_started" | "lesson_progress" | "lesson_completed";

/**
 * Which analytics event name a progress save may record. A lesson's completion event is recorded
 * once per learner and lesson: a replay, a later tick near the end or a retry is recorded as plain
 * progress. Position and credit are unaffected; this only keeps event counts honest.
 *
 * - credited lessons (self-reported policy): `lesson_completed` only for the write that made the
 *   lesson complete (`completedNow`, atomic).
 * - other lessons (checkpoint): the video end is reported but never credits here, so the event is
 *   recorded only when this learner has no `lesson_completed` event for the lesson yet.
 */
export function resolveLessonEventName(input: {
  requested: LessonEventName;
  credited: boolean;
  completedNow: boolean;
  alreadyRecorded: boolean;
}): LessonEventName {
  if (input.requested !== "lesson_completed") return input.requested;
  if (input.credited) return input.completedNow ? "lesson_completed" : "lesson_progress";
  return input.alreadyRecorded ? "lesson_progress" : "lesson_completed";
}
