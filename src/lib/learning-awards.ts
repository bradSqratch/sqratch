import { Prisma, type LegacyRewardClaimStatus } from "@prisma/client";
import prisma from "@/lib/prisma";
import { recordAdminAudit } from "@/lib/admin-audit";
import { raiseLessonProgress } from "@/lib/lesson-progress";
import { isUniqueViolationOn } from "@/lib/prisma-errors";
import {
  awardCourseCompletionPoints,
  awardLessonCompletionPoints,
  type ApplyPointLedgerEventResult,
} from "@/lib/points";

/**
 * Every lesson and course completion reward is paid from here. Nothing outside
 * this module (and `points.ts` itself) may call the two award helpers; a static
 * test pins that.
 *
 * Qualification model:
 *  - LEGACY_SELF_REPORTED lessons (every existing lesson) reward the learner's own
 *    `isCompleted` report, exactly as before. Ledger keys are unchanged.
 *  - CHECKPOINT lessons reward only a correct answer to the published checkpoint.
 *    A multiple-choice checkpoint shows engagement with the content; it does not
 *    prove attention.
 *
 * Global lock order (never acquire in reverse):
 *   Course row, Lesson row, RateLimitCounter / LegacyRewardClaim row,
 *   UserPointAccount, PointTransaction insert.
 * Lesson settle and course settle run in separate transactions, so a Lesson
 * lock is never held while a Course lock is taken.
 *
 * Every function here owns its transaction (no caller transaction is accepted)
 * so a unique violation that aborts it is mapped to DUPLICATE inside this file.
 */

type Db = typeof prisma;
type Tx = Prisma.TransactionClient;

export type AwardOutcome = {
  status: "AWARDED" | "DUPLICATE" | "NOT_ELIGIBLE" | "OWNER" | "INVALID";
  points?: number;
};

export type LearningErrorCode = "NOT_FOUND" | "INVALID_INPUT" | "CONFLICT";

/** A domain failure a route turns into 404 / 400 / 409 with this message. */
export class LearningAwardError extends Error {
  constructor(readonly code: LearningErrorCode, message: string) {
    super(message);
    this.name = "LearningAwardError";
  }
}

export const CHECKPOINT_ATTEMPT_LIMIT = 3;
export const CHECKPOINT_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
export const CHECKPOINT_PROMPT_MAX = 500;
export const CHECKPOINT_OPTION_MAX = 200;
const LEGACY_CLAIM_REASON_MAX = 500;
const CLAIM_PAGE_MAX = 50;

const lessonKey = (lessonId: string) => `lesson-completion:${lessonId}`;
const courseKey = (courseId: string) => `course-completion:${courseId}`;

/** A unique violation on the ledger key or on one of the qualification rows means "someone else already did it". */
function isDuplicateEvidence(error: unknown) {
  return (
    isUniqueViolationOn(error, "uq_point_tx_user_idempotency_key") ||
    isUniqueViolationOn(error, "uq_lesson_qual") ||
    isUniqueViolationOn(error, "uq_course_qual")
  );
}

function toOutcome(result: ApplyPointLedgerEventResult): AwardOutcome {
  if (result.applied) return { status: "AWARDED", points: result.transaction.points };
  if (result.reason === "DUPLICATE") return { status: "DUPLICATE" };
  return { status: "INVALID" };
}

/** Carries an outcome out of a transaction that must roll back. */
class RollbackWithOutcome extends Error {
  constructor(readonly outcome: AwardOutcome) {
    super("ROLLBACK_WITH_OUTCOME");
  }
}

// ---------------------------------------------------------------------------
// Row locks (exact, allowlisted raw SQL). Taken first, before any other row.
// ---------------------------------------------------------------------------

/** Shared: settlements run concurrently with each other but not with a switch. */
export async function lockLessonShared(tx: Tx, input: { lessonId: string }) {
  await tx.$queryRaw`SELECT id FROM "Lesson" WHERE id = ${input.lessonId} FOR SHARE`;
}

/** Exclusive: publish and switch serialize with every settle and with each other. */
async function lockLessonExclusive(tx: Tx, input: { lessonId: string }) {
  await tx.$queryRaw`SELECT id FROM "Lesson" WHERE id = ${input.lessonId} FOR UPDATE`;
}

// ---------------------------------------------------------------------------
// Awards
// ---------------------------------------------------------------------------

/**
 * Pays a lesson's completion reward once, if this user has earned it under the
 * lesson's current policy. The Lesson row is held FOR SHARE while the policy is
 * read and the award is written, so a concurrent switch to CHECKPOINT either
 * waits for this award or sees it in the ledger.
 */
export async function settleLessonAward(
  input: { userId: string; lessonId: string },
  db: Db = prisma,
): Promise<AwardOutcome> {
  let policy = "LEGACY_SELF_REPORTED" as "LEGACY_SELF_REPORTED" | "CHECKPOINT";
  try {
    return await db.$transaction(async (tx) => {
      await lockLessonShared(tx, input);
      const lesson = await tx.lesson.findUnique({
        where: { id: input.lessonId },
        select: {
          participationPolicy: true,
          course: { select: { experience: { select: { creator: { select: { userId: true } } } } } },
        },
      });
      if (!lesson) return { status: "INVALID" } as const;
      policy = lesson.participationPolicy;
      if (lesson.course.experience.creator.userId === input.userId) return { status: "OWNER" } as const;

      let supersededClaims = 0;
      if (lesson.participationPolicy === "CHECKPOINT") {
        const qualified = await tx.lessonQualification.findUnique({
          where: { uq_lesson_qual: { userId: input.userId, lessonId: input.lessonId } },
          select: { id: true },
        });
        if (!qualified) return { status: "NOT_ELIGIBLE" } as const;
        // A pending legacy claim is moot once this reward is paid. Closed here, before
        // the ledger write (claim row before point account), so both commit together.
        supersededClaims = (await supersedePendingClaim(tx, input)).count;
      } else {
        const completed = await tx.lessonProgress.findFirst({
          where: { userId: input.userId, lessonId: input.lessonId, isCompleted: true },
          select: { id: true },
        });
        if (!completed) return { status: "NOT_ELIGIBLE" } as const;
      }

      const outcome = toOutcome(await awardLessonCompletionPoints({ userId: input.userId, lessonId: input.lessonId, db: tx }));
      // Nothing was or had been paid: the claim is still owed, so undo closing it.
      if (outcome.status === "INVALID" && supersededClaims) throw new RollbackWithOutcome(outcome);
      return outcome;
    });
  } catch (error) {
    if (error instanceof RollbackWithOutcome) return error.outcome;
    if (!isDuplicateEvidence(error)) throw error;
    // Another transaction paid between the check and the insert, which rolled back
    // the claim update with it. Best effort: an admin decision also supersedes it.
    if (policy === "CHECKPOINT") {
      await supersedePendingClaim(db, input).catch((failure) =>
        console.error("[learning-awards] could not supersede a pending claim", failure),
      );
    }
    return { status: "DUPLICATE" };
  }
}

function supersedePendingClaim(db: Db | Tx, input: { userId: string; lessonId: string }) {
  return db.legacyRewardClaim.updateMany({
    where: { userId: input.userId, lessonId: input.lessonId, status: "PENDING_REVIEW" },
    data: { status: "SUPERSEDED", decidedAt: new Date() },
  });
}

type CourseEvidence = Array<{ lessonId: string; basis: "PROGRESS" | "QUALIFICATION" | "LEDGER" }>;

/**
 * `undefined` means no completion at all. A recorded `null` time is a completion
 * from before `completedAt` existed, so it predates every switch.
 */
function completedBeforeSwitch(completedAt: Date | null | undefined, switchedAt: Date | null) {
  if (completedAt === undefined || switchedAt === null) return false;
  return completedAt === null || completedAt <= switchedAt;
}

/**
 * Pays a course's completion reward once every active lesson is satisfied: a
 * LEGACY lesson by its `isCompleted` report, a CHECKPOINT lesson by a
 * qualification, an existing lesson-completion ledger row (a legacy award or a
 * granted claim), or a completion made before the lesson was switched (paid or
 * not). The evidence snapshot is written only in the same
 * transaction as an applied course ledger row, never for a historical award.
 */
export async function settleCourseAward(
  input: { userId: string; courseId: string },
  db: Db = prisma,
): Promise<AwardOutcome> {
  try {
    return await db.$transaction(async (tx) => {
      const course = await tx.course.findUnique({
        where: { id: input.courseId },
        select: {
          completionPointsReward: true,
          isActive: true,
          experience: { select: { isActive: true, creator: { select: { userId: true } } } },
          lessons: {
            where: { isActive: true },
            select: { id: true, participationPolicy: true, participationPolicyChangedAt: true },
          },
        },
      });
      if (!course || course.completionPointsReward <= 0 || !course.isActive || !course.experience.isActive || course.lessons.length === 0) {
        return { status: "INVALID" } as const;
      }
      if (course.experience.creator.userId === input.userId) return { status: "OWNER" } as const;

      const already = await tx.pointTransaction.findUnique({
        where: { uq_point_tx_user_idempotency_key: { userId: input.userId, idempotencyKey: courseKey(input.courseId) } },
        select: { id: true },
      });
      if (already) return { status: "DUPLICATE" } as const;

      const lessonIds = course.lessons.map((lesson) => lesson.id);
      const checkpointIds = course.lessons.filter((lesson) => lesson.participationPolicy === "CHECKPOINT").map((lesson) => lesson.id);
      const [completed, qualified, paid] = await Promise.all([
        tx.lessonProgress.findMany({
          where: { userId: input.userId, isCompleted: true, lessonId: { in: lessonIds } },
          select: { lessonId: true, completedAt: true },
        }),
        checkpointIds.length
          ? tx.lessonQualification.findMany({ where: { userId: input.userId, lessonId: { in: checkpointIds } }, select: { lessonId: true } })
          : [],
        checkpointIds.length
          ? tx.pointTransaction.findMany({
              where: { userId: input.userId, idempotencyKey: { in: checkpointIds.map(lessonKey) } },
              select: { idempotencyKey: true },
            })
          : [],
      ]);
      const completedAt = new Map(completed.map((row) => [row.lessonId, row.completedAt]));
      const qualifiedSet = new Set(qualified.map((row) => row.lessonId));
      const paidKeys = new Set(paid.map((row) => row.idempotencyKey));

      const evidence: CourseEvidence = [];
      for (const lesson of course.lessons) {
        if (lesson.participationPolicy === "CHECKPOINT") {
          if (qualifiedSet.has(lesson.id)) evidence.push({ lessonId: lesson.id, basis: "QUALIFICATION" });
          else if (paidKeys.has(lessonKey(lesson.id))) evidence.push({ lessonId: lesson.id, basis: "LEDGER" });
          else if (completedBeforeSwitch(completedAt.get(lesson.id), lesson.participationPolicyChangedAt)) {
            evidence.push({ lessonId: lesson.id, basis: "PROGRESS" });
          } else return { status: "NOT_ELIGIBLE" } as const;
        } else if (completedAt.has(lesson.id)) {
          evidence.push({ lessonId: lesson.id, basis: "PROGRESS" });
        } else {
          return { status: "NOT_ELIGIBLE" } as const;
        }
      }

      await tx.courseQualification.create({ data: { userId: input.userId, courseId: input.courseId, lessonIds: evidence } });
      const outcome = toOutcome(await awardCourseCompletionPoints({ userId: input.userId, courseId: input.courseId, db: tx }));
      // Not paid after all: roll the evidence row back with it.
      if (outcome.status !== "AWARDED") throw new RollbackWithOutcome(outcome);
      return outcome;
    });
  } catch (error) {
    if (error instanceof RollbackWithOutcome) return error.outcome;
    if (isDuplicateEvidence(error)) return { status: "DUPLICATE" };
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Checkpoints: learner side
// ---------------------------------------------------------------------------

export type PublicCheckpoint = { id: string; version: number; prompt: string; options: string[] };

export function parseCheckpointOptions(value: Prisma.JsonValue): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/** The current published checkpoint with an explicit select: the answer relation is never read. */
export async function getPublicCheckpoint(lessonId: string, db: Db = prisma): Promise<PublicCheckpoint | null> {
  const row = await db.lessonCheckpoint.findFirst({
    where: { lessonId, retiredAt: null },
    select: { id: true, version: true, prompt: true, options: true },
  });
  return row ? { id: row.id, version: row.version, prompt: row.prompt, options: parseCheckpointOptions(row.options) } : null;
}

/** What the signed-in viewer's own state is for one lesson. No answers. */
export async function getLearnerLessonState(
  input: { userId: string | null; lessonId: string },
  db: Db = prisma,
): Promise<{ participationPolicy: "LEGACY_SELF_REPORTED" | "CHECKPOINT"; completionPointsReward: number; qualified: boolean; claimStatus: LegacyRewardClaimStatus | null }> {
  const lesson = await db.lesson.findUnique({
    where: { id: input.lessonId },
    select: { participationPolicy: true, completionPointsReward: true },
  });
  if (!lesson) throw new LearningAwardError("NOT_FOUND", "Lesson not found.");
  if (!input.userId) {
    return { ...lesson, qualified: false, claimStatus: null };
  }
  const [qualification, claim] = await Promise.all([
    db.lessonQualification.findUnique({
      where: { uq_lesson_qual: { userId: input.userId, lessonId: input.lessonId } },
      select: { id: true },
    }),
    db.legacyRewardClaim.findUnique({
      where: { userId_lessonId: { userId: input.userId, lessonId: input.lessonId } },
      select: { status: true },
    }),
  ]);
  return { ...lesson, qualified: Boolean(qualification), claimStatus: claim?.status ?? null };
}

export type CheckpointSubmitResult = {
  result: "CORRECT" | "INCORRECT" | "ALREADY_QUALIFIED" | "RATE_LIMITED" | "CHECKPOINT_CHANGED";
  retryAt?: Date;
  lesson?: AwardOutcome;
  course?: AwardOutcome;
};

/**
 * At most CHECKPOINT_ATTEMPT_LIMIT attempts per user per lesson per window. Three
 * single-row atomic statements on the existing RateLimitCounter table, always on
 * Postgres and fail-closed: a database error is thrown, never waved through.
 * Keyed per lesson (not per checkpoint) so publishing a new version cannot reset a
 * learner's window. Fixed window: up to twice the limit can fit around a boundary.
 */
async function consumeCheckpointAttempt(db: Db, userId: string, lessonId: string) {
  const key = `checkpoint-attempt:${userId}:${lessonId}`;
  const now = new Date();
  const resetAt = new Date(now.getTime() + CHECKPOINT_ATTEMPT_WINDOW_MS);
  await db.rateLimitCounter.createMany({ data: [{ key, count: 0, resetAt }], skipDuplicates: true });
  await db.rateLimitCounter.updateMany({ where: { key, resetAt: { lte: now } }, data: { count: 0, resetAt } });
  const row = await db.rateLimitCounter.update({
    where: { key },
    data: { count: { increment: 1 } },
    select: { count: true, resetAt: true },
  });
  if (Math.random() < 0.01) {
    void db.rateLimitCounter
      .deleteMany({ where: { key: { startsWith: "checkpoint-attempt:" }, resetAt: { lt: new Date(now.getTime() - 60 * 60 * 1000) } } })
      .catch(() => undefined);
  }
  return { allowed: row.count <= CHECKPOINT_ATTEMPT_LIMIT, resetAt: row.resetAt };
}

async function settleBoth(db: Db, input: { userId: string; lessonId: string }) {
  const lesson = await db.lesson.findUnique({ where: { id: input.lessonId }, select: { courseId: true } });
  const out: { lesson?: AwardOutcome; course?: AwardOutcome } = {};
  if (!lesson) return out;
  // Failures are logged, not surfaced: the qualification is already committed and the
  // sign-in heal (or a resubmit, which re-runs this) finishes the payout.
  try {
    out.lesson = await settleLessonAward(input, db);
    out.course = await settleCourseAward({ userId: input.userId, courseId: lesson.courseId }, db);
  } catch (error) {
    console.error("[learning-awards] settle after qualification failed", error);
  }
  return out;
}

export async function submitCheckpointAnswer(
  input: { userId: string; lessonId: string; checkpointId: string; selectedIndex: number; isOwner: boolean },
  db: Db = prisma,
): Promise<CheckpointSubmitResult> {
  if (!Number.isInteger(input.selectedIndex) || input.selectedIndex < 0) {
    throw new LearningAwardError("INVALID_INPUT", "selectedIndex must be a non-negative integer.");
  }

  const lesson = await db.lesson.findUnique({ where: { id: input.lessonId }, select: { participationPolicy: true } });
  if (!lesson) throw new LearningAwardError("NOT_FOUND", "Lesson not found.");

  // Reads only: the answer is not selected here.
  const loadCurrent = () =>
    db.lessonCheckpoint.findFirst({ where: { lessonId: input.lessonId, retiredAt: null }, select: { id: true, options: true } });

  if (input.isOwner) {
    // The experience owner may try the checkpoint but never earns, is never limited and leaves no record.
    const current = await db.lessonCheckpoint.findFirst({
      where: { lessonId: input.lessonId, retiredAt: null },
      select: { id: true, options: true, answer: { select: { correctOptionIndex: true } } },
    });
    if (!current) throw new LearningAwardError("CONFLICT", "This lesson has no published checkpoint.");
    if (current.id !== input.checkpointId) return { result: "CHECKPOINT_CHANGED" };
    if (input.selectedIndex >= parseCheckpointOptions(current.options).length) {
      throw new LearningAwardError("INVALID_INPUT", "selectedIndex is out of range.");
    }
    return { result: current.answer?.correctOptionIndex === input.selectedIndex ? "CORRECT" : "INCORRECT" };
  }

  if (lesson.participationPolicy !== "CHECKPOINT") {
    throw new LearningAwardError("CONFLICT", "This lesson does not use a checkpoint.");
  }

  const qualified = await db.lessonQualification.findUnique({
    where: { uq_lesson_qual: { userId: input.userId, lessonId: input.lessonId } },
    select: { id: true },
  });
  if (qualified) {
    // Re-runs the settle so a payout that failed after the first correct answer is
    // completed, but no more often than answers are allowed (sign-in also heals).
    const retry = await consumeCheckpointAttempt(db, input.userId, input.lessonId);
    return { result: "ALREADY_QUALIFIED", ...(retry.allowed ? await settleBoth(db, input) : {}) };
  }

  const current = await loadCurrent();
  if (!current) throw new LearningAwardError("CONFLICT", "This lesson has no published checkpoint.");
  if (current.id !== input.checkpointId) return { result: "CHECKPOINT_CHANGED" };
  if (input.selectedIndex >= parseCheckpointOptions(current.options).length) {
    throw new LearningAwardError("INVALID_INPUT", "selectedIndex is out of range.");
  }

  const attempt = await consumeCheckpointAttempt(db, input.userId, input.lessonId);
  if (!attempt.allowed) return { result: "RATE_LIMITED", retryAt: attempt.resetAt };

  const graded = await db.$transaction(async (tx) => {
    // Shared lesson lock, then re-read: a publish (exclusive lock) either finished and
    // retired this version, or waits until this answer is recorded.
    await lockLessonShared(tx, input);
    const live = await tx.lessonCheckpoint.findFirst({
      where: { lessonId: input.lessonId, retiredAt: null },
      select: { id: true, version: true, answer: { select: { correctOptionIndex: true } } },
    });
    if (!live || live.id !== input.checkpointId) return "CHECKPOINT_CHANGED" as const;
    if (!live.answer) throw new Error("Checkpoint has no answer.");
    const isCorrect = live.answer.correctOptionIndex === input.selectedIndex;
    await tx.lessonCheckpointAttempt.create({
      data: { userId: input.userId, lessonId: input.lessonId, checkpointId: live.id, isCorrect },
    });
    if (!isCorrect) return "INCORRECT" as const;
    await tx.lessonQualification.createMany({
      data: [{ userId: input.userId, lessonId: input.lessonId, checkpointId: live.id, checkpointVersion: live.version }],
      skipDuplicates: true,
    });
    // A correct answer is also completion: course progress and the sign-in heal read isCompleted.
    await raiseLessonProgress(tx, { userId: input.userId }, { lessonId: input.lessonId, lastPositionSeconds: 0, isCompleted: true });
    return "CORRECT" as const;
  });

  if (graded === "CHECKPOINT_CHANGED") return { result: "CHECKPOINT_CHANGED" };
  if (graded === "INCORRECT") return { result: "INCORRECT" };
  return { result: "CORRECT", ...(await settleBoth(db, input)) };
}

// ---------------------------------------------------------------------------
// Checkpoints: creator side
// ---------------------------------------------------------------------------

export type CreatorCheckpoint = {
  lessonId: string;
  participationPolicy: "LEGACY_SELF_REPORTED" | "CHECKPOINT";
  current: { id: string; version: number; prompt: string; options: string[]; correctOptionIndex: number; publishedAt: Date } | null;
  versionCount: number;
};

const ownedLessonWhere = (lessonId: string, ownerUserId: string) => ({
  id: lessonId,
  course: { experience: { creator: { userId: ownerUserId } } },
});

/** Owner only. Null when the lesson does not exist or is not the caller's. */
export async function getCreatorCheckpoint(
  input: { lessonId: string; ownerUserId: string },
  db: Db = prisma,
): Promise<CreatorCheckpoint | null> {
  const lesson = await db.lesson.findFirst({
    where: ownedLessonWhere(input.lessonId, input.ownerUserId),
    select: {
      id: true,
      participationPolicy: true,
      checkpoints: {
        orderBy: { version: "desc" },
        select: {
          id: true, version: true, prompt: true, options: true, publishedAt: true, retiredAt: true,
          answer: { select: { correctOptionIndex: true } },
        },
      },
    },
  });
  if (!lesson) return null;
  const live = lesson.checkpoints.find((row) => row.retiredAt === null);
  return {
    lessonId: lesson.id,
    participationPolicy: lesson.participationPolicy,
    current: live && live.answer
      ? {
          id: live.id,
          version: live.version,
          prompt: live.prompt,
          options: parseCheckpointOptions(live.options),
          correctOptionIndex: live.answer.correctOptionIndex,
          publishedAt: live.publishedAt,
        }
      : null,
    versionCount: lesson.checkpoints.length,
  };
}

export function validateCheckpointInput(input: { prompt: unknown; options: unknown; correctOptionIndex: unknown }) {
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt || prompt.length > CHECKPOINT_PROMPT_MAX) {
    throw new LearningAwardError("INVALID_INPUT", `The question is required and at most ${CHECKPOINT_PROMPT_MAX} characters.`);
  }
  if (!Array.isArray(input.options) || input.options.length < 2 || input.options.length > 6) {
    throw new LearningAwardError("INVALID_INPUT", "Provide between 2 and 6 answer options.");
  }
  const options = input.options.map((option) => (typeof option === "string" ? option.trim() : ""));
  if (options.some((option) => !option || option.length > CHECKPOINT_OPTION_MAX)) {
    throw new LearningAwardError("INVALID_INPUT", `Every option is required and at most ${CHECKPOINT_OPTION_MAX} characters.`);
  }
  if (new Set(options.map((option) => option.toLowerCase())).size !== options.length) {
    throw new LearningAwardError("INVALID_INPUT", "Answer options must be different from each other.");
  }
  const { correctOptionIndex } = input;
  if (typeof correctOptionIndex !== "number" || !Number.isInteger(correctOptionIndex) || correctOptionIndex < 0 || correctOptionIndex >= options.length) {
    throw new LearningAwardError("INVALID_INPUT", "Choose which option is correct.");
  }
  return { prompt, options, correctOptionIndex };
}

/** Publishes the next immutable version and retires the previous one. */
export async function publishCheckpoint(
  input: { lessonId: string; ownerUserId: string; prompt: string; options: string[]; correctOptionIndex: number },
  db: Db = prisma,
): Promise<{ checkpointId: string; version: number }> {
  const valid = validateCheckpointInput(input);
  return db.$transaction(async (tx) => {
    await lockLessonExclusive(tx, input);
    const lesson = await tx.lesson.findFirst({ where: ownedLessonWhere(input.lessonId, input.ownerUserId), select: { id: true } });
    if (!lesson) throw new LearningAwardError("NOT_FOUND", "Lesson not found.");
    const latest = await tx.lessonCheckpoint.aggregate({ where: { lessonId: input.lessonId }, _max: { version: true } });
    // The only update a checkpoint row ever receives: retiring the live version.
    await tx.lessonCheckpoint.updateMany({ where: { lessonId: input.lessonId, retiredAt: null }, data: { retiredAt: new Date() } });
    const created = await tx.lessonCheckpoint.create({
      data: {
        lessonId: input.lessonId,
        version: (latest._max.version ?? 0) + 1,
        prompt: valid.prompt,
        options: valid.options,
        answer: { create: { correctOptionIndex: valid.correctOptionIndex } },
      },
      select: { id: true, version: true },
    });
    return { checkpointId: created.id, version: created.version };
  });
}

/**
 * One-way switch to CHECKPOINT. In the same transaction, every learner who
 * completed the lesson but was never paid gets a PENDING_REVIEW claim, so the
 * change cannot silently strand an unpaid legacy completer. Idempotent.
 */
export async function switchLessonToCheckpoint(
  input: { lessonId: string; ownerUserId: string },
  db: Db = prisma,
): Promise<{ alreadySwitched: boolean; claimsCreated: number }> {
  return db.$transaction(async (tx) => {
    await lockLessonExclusive(tx, input);
    const lesson = await tx.lesson.findFirst({
      where: ownedLessonWhere(input.lessonId, input.ownerUserId),
      select: { participationPolicy: true },
    });
    if (!lesson) throw new LearningAwardError("NOT_FOUND", "Lesson not found.");
    if (lesson.participationPolicy === "CHECKPOINT") return { alreadySwitched: true, claimsCreated: 0 };

    const checkpoint = await tx.lessonCheckpoint.findFirst({ where: { lessonId: input.lessonId, retiredAt: null }, select: { id: true } });
    if (!checkpoint) throw new LearningAwardError("CONFLICT", "Publish a checkpoint before switching this lesson.");

    await tx.lesson.update({
      where: { id: input.lessonId },
      data: { participationPolicy: "CHECKPOINT", participationPolicyChangedAt: new Date() },
    });

    // Claims are recorded even when the reward is 0 now: the completion stays
    // eligible, and the claim reaches the review queue once there is a reward.
    const completed = await tx.lessonProgress.findMany({
      where: { lessonId: input.lessonId, isCompleted: true, userId: { not: null } },
      select: { userId: true, completedAt: true },
    });
    const paid = await tx.pointTransaction.findMany({
      where: { idempotencyKey: lessonKey(input.lessonId) },
      select: { userId: true },
    });
    const paidUsers = new Set(paid.map((row) => row.userId));
    const unpaid = completed.filter(
      (row): row is { userId: string; completedAt: Date | null } =>
        row.userId !== null && row.userId !== input.ownerUserId && !paidUsers.has(row.userId),
    );
    let claimsCreated = 0;
    if (unpaid.length) {
      const created = await tx.legacyRewardClaim.createMany({
        data: unpaid.map((row) => ({ userId: row.userId, lessonId: input.lessonId, completedAt: row.completedAt })),
        skipDuplicates: true,
      });
      claimsCreated = created.count;
    }
    return { alreadySwitched: false, claimsCreated };
  });
}

// ---------------------------------------------------------------------------
// Legacy reward claims (admin)
// ---------------------------------------------------------------------------

export type LegacyClaimRow = {
  id: string;
  status: LegacyRewardClaimStatus;
  /** The lesson's reward now: what a grant would pay. */
  currentRewardPoints: number;
  completedAt: Date | null;
  createdAt: Date;
  decidedAt: Date | null;
  learnerDisplayName: string;
  lesson: { id: string; title: string };
  course: { id: string; title: string };
  experience: { id: string; title: string };
};

/**
 * Bounded page for the admin queue. Never selects an email. A pending claim on a
 * lesson that currently pays nothing has nothing to decide, so it is not listed.
 */
export async function listLegacyRewardClaims(
  input: { status?: LegacyRewardClaimStatus; cursor?: string | null; limit?: number },
  db: Db = prisma,
): Promise<{ data: LegacyClaimRow[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(Math.floor(input.limit ?? 25), 1), CLAIM_PAGE_MAX);
  const rows = await db.legacyRewardClaim.findMany({
    where:
      (input.status ?? "PENDING_REVIEW") === "PENDING_REVIEW"
        ? { status: "PENDING_REVIEW", lesson: { completionPointsReward: { gt: 0 } } }
        : { status: input.status },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    select: {
      id: true,
      status: true,
      completedAt: true,
      createdAt: true,
      decidedAt: true,
      user: { select: { name: true } },
      lesson: {
        select: {
          id: true,
          title: true,
          completionPointsReward: true,
          course: { select: { id: true, title: true, experience: { select: { id: true, title: true } } } },
        },
      },
    },
  });
  const page = rows.slice(0, limit);
  return {
    data: page.map((row) => ({
      id: row.id,
      status: row.status,
      currentRewardPoints: row.lesson.completionPointsReward,
      completedAt: row.completedAt,
      createdAt: row.createdAt,
      decidedAt: row.decidedAt,
      learnerDisplayName: row.user.name?.trim() || "Learner",
      lesson: { id: row.lesson.id, title: row.lesson.title },
      course: { id: row.lesson.course.id, title: row.lesson.course.title },
      experience: { id: row.lesson.course.experience.id, title: row.lesson.course.experience.title },
    })),
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
  };
}

export type ClaimDecision = {
  status: LegacyRewardClaimStatus;
  pointTransactionId?: string;
  /** True when the claim had already left PENDING_REVIEW before this call. */
  alreadyDecided: boolean;
};

async function decideInTransaction(
  tx: Tx,
  input: { claimId: string; actorId: string; decision: "GRANT" | "DECLINE" },
  reason: string | null,
): Promise<ClaimDecision> {
  // Conditional write that takes the claim row lock without changing its status.
  const locked = await tx.legacyRewardClaim.updateMany({
    where: { id: input.claimId, status: "PENDING_REVIEW" },
    data: { decidedById: input.actorId },
  });
  const claim = await tx.legacyRewardClaim.findUnique({
    where: { id: input.claimId },
    select: { id: true, userId: true, lessonId: true, status: true, pointTransactionId: true },
  });
  if (!claim) throw new LearningAwardError("NOT_FOUND", "Claim not found.");
  if (locked.count === 0) {
    return { status: claim.status, pointTransactionId: claim.pointTransactionId ?? undefined, alreadyDecided: true };
  }
  // Separation of duties: an administrator cannot pay their own claim (declining it stays allowed).
  if (input.decision === "GRANT" && claim.userId === input.actorId) {
    throw new LearningAwardError("CONFLICT", "You cannot grant your own claim. Ask another administrator.");
  }

  const before = { status: "PENDING_REVIEW", lessonId: claim.lessonId };
  const finish = async (
    status: LegacyRewardClaimStatus,
    action: "legacy_reward_claim.grant" | "legacy_reward_claim.decline" | "legacy_reward_claim.supersede",
    extra: { pointTransactionId?: string; points?: number } = {},
  ): Promise<ClaimDecision> => {
    await tx.legacyRewardClaim.update({
      where: { id: claim.id },
      data: {
        status,
        decidedById: input.actorId,
        decidedAt: new Date(),
        ...(action === "legacy_reward_claim.grant" ? { pointTransactionId: extra.pointTransactionId ?? null } : {}),
      },
    });
    await recordAdminAudit(tx, {
      actorId: input.actorId,
      action,
      targetType: "LegacyRewardClaim",
      targetId: claim.id,
      before,
      after: { status, lessonId: claim.lessonId, points: extra.points, pointTransactionId: extra.pointTransactionId },
      reason,
    });
    return { status, pointTransactionId: action === "legacy_reward_claim.grant" ? extra.pointTransactionId : undefined, alreadyDecided: false };
  };

  if (input.decision === "DECLINE") return finish("DECLINED", "legacy_reward_claim.decline");

  const paid = await tx.pointTransaction.findUnique({
    where: { uq_point_tx_user_idempotency_key: { userId: claim.userId, idempotencyKey: lessonKey(claim.lessonId) } },
    select: { id: true, points: true },
  });
  if (paid) return finish("SUPERSEDED", "legacy_reward_claim.supersede", { pointTransactionId: paid.id, points: paid.points });

  const lesson = await tx.lesson.findUnique({
    where: { id: claim.lessonId },
    select: {
      completionPointsReward: true,
      isActive: true,
      course: { select: { isActive: true, experience: { select: { isActive: true, creator: { select: { userId: true } } } } } },
    },
  });
  if (!lesson) throw new LearningAwardError("NOT_FOUND", "The lesson no longer exists.");
  if (lesson.course.experience.creator.userId === claim.userId) {
    throw new LearningAwardError("CONFLICT", "The learner owns this experience and cannot earn its rewards. Decline the claim.");
  }
  if (!lesson.isActive || !lesson.course.isActive || !lesson.course.experience.isActive) {
    throw new LearningAwardError("CONFLICT", "The lesson, its course or its experience is not active and published. Publish it again before granting, or decline the claim.");
  }
  if (lesson.completionPointsReward <= 0) {
    throw new LearningAwardError("CONFLICT", "The lesson has no completion reward right now. Leave the claim pending, or decline it.");
  }
  const award = await awardLessonCompletionPoints({ userId: claim.userId, lessonId: claim.lessonId, db: tx });
  if (award.applied) {
    return finish("GRANTED", "legacy_reward_claim.grant", { pointTransactionId: award.transaction.id, points: award.transaction.points });
  }
  if (award.reason === "DUPLICATE") return finish("SUPERSEDED", "legacy_reward_claim.supersede");
  throw new LearningAwardError("CONFLICT", "The reward could not be paid for this claim.");
}

/**
 * Admin decision on one claim. GRANT pays the lesson's CURRENT reward under the unchanged
 * `lesson-completion:{id}` ledger key, so it can never double-pay; the audit row
 * is written in the same transaction as the decision.
 */
export async function decideLegacyRewardClaim(
  input: { claimId: string; actorId: string; decision: "GRANT" | "DECLINE"; reason?: string | null },
  db: Db = prisma,
): Promise<ClaimDecision> {
  if (input.decision !== "GRANT" && input.decision !== "DECLINE") {
    throw new LearningAwardError("INVALID_INPUT", "decision must be GRANT or DECLINE.");
  }
  const reason = input.reason?.trim() || null;
  if (input.decision === "DECLINE" && !reason) {
    throw new LearningAwardError("INVALID_INPUT", "A reason is required to decline a claim.");
  }
  if (reason && reason.length > LEGACY_CLAIM_REASON_MAX) {
    throw new LearningAwardError("INVALID_INPUT", `The reason must be at most ${LEGACY_CLAIM_REASON_MAX} characters.`);
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await db.$transaction((tx) => decideInTransaction(tx, input, reason));
    } catch (error) {
      // The learner was paid by another path while this transaction ran; the retry sees the key and supersedes.
      if (attempt === 0 && isDuplicateEvidence(error)) continue;
      throw error;
    }
  }
}

// ---------------------------------------------------------------------------
// Sign-in heal
// ---------------------------------------------------------------------------

/**
 * Pays completion rewards the account has earned but not been paid. Derived
 * entirely from committed rows, so a later call finishes whatever an earlier
 * failed call could not. Lessons come from `isCompleted` progress (LEGACY) and
 * from qualifications (CHECKPOINT); courses from progress and qualifications.
 * Eligibility is applied here to keep the scan small and again, authoritatively,
 * inside the settle functions.
 */
export async function settleOutstandingLearningAwards(
  userId: string,
  onError: (error: unknown) => void = () => undefined,
  db: Db = prisma,
): Promise<number> {
  const visible = {
    isActive: true,
    experience: { isActive: true, creator: { userId: { not: userId } } },
  } as const;
  let awarded = 0;

  const [progressLessons, qualifiedLessons] = await Promise.all([
    db.lessonProgress.findMany({
      where: {
        userId,
        isCompleted: true,
        lesson: { isActive: true, participationPolicy: "LEGACY_SELF_REPORTED", completionPointsReward: { gt: 0 }, course: visible },
      },
      select: { lessonId: true },
    }),
    db.lessonQualification.findMany({
      where: { userId, lesson: { isActive: true, completionPointsReward: { gt: 0 }, course: visible } },
      select: { lessonId: true },
    }),
  ]);
  const lessonIds = [...new Set([...progressLessons, ...qualifiedLessons].map((row) => row.lessonId))];
  if (lessonIds.length) {
    const paid = await db.pointTransaction.findMany({
      where: { userId, idempotencyKey: { in: lessonIds.map(lessonKey) } },
      select: { idempotencyKey: true },
    });
    const paidKeys = new Set(paid.map((row) => row.idempotencyKey));
    for (const lessonId of lessonIds) {
      if (paidKeys.has(lessonKey(lessonId))) continue;
      try {
        if ((await settleLessonAward({ userId, lessonId }, db)).status === "AWARDED") awarded += 1;
      } catch (error) {
        onError(error);
      }
    }
  }

  const courseWhere = { isActive: true, course: { ...visible, completionPointsReward: { gt: 0 } } } as const;
  const [progressCourses, qualifiedCourses] = await Promise.all([
    db.lessonProgress.findMany({
      where: { userId, isCompleted: true, lesson: courseWhere },
      select: { lesson: { select: { courseId: true } } },
    }),
    db.lessonQualification.findMany({
      where: { userId, lesson: courseWhere },
      select: { lesson: { select: { courseId: true } } },
    }),
  ]);
  const courseIds = [...new Set([...progressCourses, ...qualifiedCourses].map((row) => row.lesson.courseId))];
  if (courseIds.length) {
    const paid = await db.pointTransaction.findMany({
      where: { userId, idempotencyKey: { in: courseIds.map(courseKey) } },
      select: { idempotencyKey: true },
    });
    const paidKeys = new Set(paid.map((row) => row.idempotencyKey));
    for (const courseId of courseIds) {
      if (paidKeys.has(courseKey(courseId))) continue;
      try {
        if ((await settleCourseAward({ userId, courseId }, db)).status === "AWARDED") awarded += 1;
      } catch (error) {
        onError(error);
      }
    }
  }

  return awarded;
}
