import { test } from "node:test";
import assert from "node:assert/strict";
import { realDbTest } from "./helpers/real-db";
import { buildLearningWorld, type LearningWorld } from "./helpers/learning-world";

const { skipReason } = realDbTest("LEARNING_AWARDS_REAL_DB");

/**
 * Mandatory: for an all-legacy course the new service must leave exactly the
 * ledger rows and account totals the pre-change helpers did. "Old" calls
 * awardLessonCompletionPoints / awardCourseCompletionPoints directly, as the
 * progress route and the sign-in scan did; "new" goes through learning-awards.
 */
type Mode = "old" | "new";

/** The pre-change settleOutstandingCompletionAwards, kept here as the reference implementation. */
async function oldSettleOutstanding(world: LearningWorld, userId: string) {
  const { awardLessonCompletionPoints, awardCourseCompletionPoints } = await import("../src/lib/points");
  const { prisma } = world;
  const visible = { isActive: true, experience: { isActive: true, creator: { userId: { not: userId } } } } as const;
  let awarded = 0;
  const lessonRows = await prisma.lessonProgress.findMany({
    where: { userId, isCompleted: true, lesson: { isActive: true, completionPointsReward: { gt: 0 }, course: visible } },
    select: { lessonId: true },
  });
  const lessonIds = [...new Set(lessonRows.map((row) => row.lessonId))];
  const paidLessons = new Set(
    (await prisma.pointTransaction.findMany({ where: { userId, idempotencyKey: { in: lessonIds.map((id) => `lesson-completion:${id}`) } }, select: { idempotencyKey: true } })).map((row) => row.idempotencyKey),
  );
  for (const lessonId of lessonIds) {
    if (paidLessons.has(`lesson-completion:${lessonId}`)) continue;
    if ((await awardLessonCompletionPoints({ userId, lessonId })).applied) awarded += 1;
  }
  const courseRows = await prisma.lessonProgress.findMany({
    where: { userId, isCompleted: true, lesson: { isActive: true, course: { ...visible, completionPointsReward: { gt: 0 } } } },
    select: { lesson: { select: { courseId: true } } },
  });
  const courseIds = [...new Set(courseRows.map((row) => row.lesson.courseId))];
  const paidCourses = new Set(
    (await prisma.pointTransaction.findMany({ where: { userId, idempotencyKey: { in: courseIds.map((id) => `course-completion:${id}`) } }, select: { idempotencyKey: true } })).map((row) => row.idempotencyKey),
  );
  for (const courseId of courseIds) {
    if (paidCourses.has(`course-completion:${courseId}`)) continue;
    if ((await awardCourseCompletionPoints({ userId, courseId })).applied) awarded += 1;
  }
  return awarded;
}

/** One progress save as the route performs it, for the given path. */
async function routeSave(world: LearningWorld, mode: Mode, userId: string, lessonId: string) {
  const { raiseLessonProgress } = await import("../src/lib/lesson-progress");
  await raiseLessonProgress(world.prisma, { userId }, { lessonId, lastPositionSeconds: 30, isCompleted: true });
  if (mode === "old") {
    const { awardLessonCompletionPoints, awardCourseCompletionPoints } = await import("../src/lib/points");
    await awardLessonCompletionPoints({ userId, lessonId });
    await awardCourseCompletionPoints({ userId, courseId: world.course.id });
  } else {
    const { settleLessonAward, settleCourseAward } = await import("../src/lib/learning-awards");
    await settleLessonAward({ userId, lessonId });
    await settleCourseAward({ userId, courseId: world.course.id });
  }
}

async function settleOutstanding(world: LearningWorld, mode: Mode, userId: string) {
  if (mode === "old") return oldSettleOutstanding(world, userId);
  const { settleOutstandingCompletionAwards } = await import("../src/lib/anonymous-transfer");
  return settleOutstandingCompletionAwards(userId);
}

async function runScenario(mode: Mode) {
  // Lessons: L1 reward 5, L2 reward 0, L3 reward 7, L4 inactive reward 9. Course reward 20.
  const world = await buildLearningWorld({ lessonRewards: [5, 0, 7, 9], courseReward: 20 });
  const [l1, l2, l3, l4] = world.lessons;
  await world.prisma.lesson.update({ where: { id: l4.id }, data: { isActive: false } });
  try {
    const full = await world.newUser("full");
    const partial = await world.newUser("partial");
    const late = await world.newUser("late");
    const anon = await world.newUser("anon");

    // Progress route: full completion, partial completion, and the owner.
    for (const lesson of [l1, l2, l3]) await routeSave(world, mode, full.id, lesson.id);
    for (const lesson of [l1, l3]) await routeSave(world, mode, partial.id, lesson.id);
    for (const lesson of [l1, l2, l3]) await routeSave(world, mode, world.ownerUser.id, lesson.id);
    await routeSave(world, mode, full.id, l1.id); // repeat save

    // Sign-in scan: completions that were never rewarded.
    for (const lesson of [l1, l2, l3]) await world.complete(late.id, lesson.id);
    await settleOutstanding(world, mode, late.id);

    // Anonymous transfer: the anonymous completion moves and is rewarded.
    const sessionId = await world.anonSession();
    for (const lesson of [l1, l2, l3]) {
      await world.prisma.lessonProgress.create({ data: { sessionId, lessonId: lesson.id, isCompleted: true, lastPositionSeconds: 10 } });
    }
    if (mode === "new") {
      const { transferAnonymousState } = await import("../src/lib/anonymous-transfer");
      assert.equal((await transferAnonymousState({ userId: anon.id, sessionId })).status, "complete");
    } else {
      const { raiseLessonProgress } = await import("../src/lib/lesson-progress");
      for (const lesson of [l1, l2, l3]) await raiseLessonProgress(world.prisma, { userId: anon.id }, { lessonId: lesson.id, lastPositionSeconds: 10, isCompleted: true });
      await oldSettleOutstanding(world, anon.id);
    }

    // A reward raised from 0 is healed at the next sign-in, for the learner who already finished.
    await world.prisma.lesson.update({ where: { id: l2.id }, data: { completionPointsReward: 4 } });
    await settleOutstanding(world, mode, full.id);
    await settleOutstanding(world, mode, partial.id);

    const label = new Map<string, string>([[world.course.id, "C"], [l1.id, "L1"], [l2.id, "L2"], [l3.id, "L3"], [l4.id, "L4"]]);
    const normalize = (value: string | null) => (value ? value.replace(/[a-z0-9]{20,}/g, (id) => label.get(id) ?? id) : value);
    const snapshot: Record<string, unknown> = {};
    for (const [name, user] of [["full", full], ["partial", partial], ["owner", world.ownerUser], ["late", late], ["anon", anon]] as const) {
      const ledger = await world.ledger(user.id);
      snapshot[name] = {
        rows: ledger.rows.map((row) => ({ ...row, sourceId: normalize(row.sourceId), idempotencyKey: normalize(row.idempotencyKey) })),
        spendable: ledger.spendable,
        lifetimeEarned: ledger.lifetimeEarned,
      };
    }
    return snapshot;
  } finally {
    await world.cleanup();
  }
}

test("legacy equivalence: the new service leaves the same ledger rows and account totals as the old helpers", { skip: skipReason }, async () => {
  const oldPath = await runScenario("old");
  const newPath = await runScenario("new");
  assert.deepEqual(newPath, oldPath);

  const full = oldPath.full as { rows: Array<{ idempotencyKey: string }>; spendable: number };
  // Sanity: the scenario really paid things (so equality is not two empty ledgers).
  assert.deepEqual(full.rows.map((row) => row.idempotencyKey), ["course-completion:C", "lesson-completion:L1", "lesson-completion:L2", "lesson-completion:L3"]);
  assert.equal(full.spendable, 20 + 5 + 4 + 7);
  assert.equal((oldPath.partial as { spendable: number }).spendable, 5 + 7);
  assert.equal((oldPath.owner as { rows: unknown[] }).rows.length, 0);
});

test("a legacy award writes the same keys and one course evidence row; a repeat writes nothing", { skip: skipReason }, async () => {
  const { settleLessonAward, settleCourseAward } = await import("../src/lib/learning-awards");
  const world = await buildLearningWorld({ lessonRewards: [5, 3], courseReward: 10 });
  try {
    const learner = await world.newUser();
    for (const lesson of world.lessons) await world.complete(learner.id, lesson.id);
    assert.deepEqual(await settleLessonAward({ userId: learner.id, lessonId: world.lessons[0].id }), { status: "AWARDED", points: 5 });
    assert.equal((await settleLessonAward({ userId: learner.id, lessonId: world.lessons[0].id })).status, "DUPLICATE");
    assert.equal((await settleCourseAward({ userId: learner.id, courseId: world.course.id })).status, "AWARDED");
    assert.equal((await settleCourseAward({ userId: learner.id, courseId: world.course.id })).status, "DUPLICATE");
    assert.deepEqual((await world.ledger(learner.id)).keys, [`course-completion:${world.course.id}`, `lesson-completion:${world.lessons[0].id}`]);
    const evidence = await world.prisma.courseQualification.findMany({ where: { userId: learner.id, courseId: world.course.id } });
    assert.equal(evidence.length, 1);
    assert.deepEqual(
      (evidence[0].lessonIds as Array<{ basis: string }>).map((entry) => entry.basis),
      ["PROGRESS", "PROGRESS"],
    );
  } finally {
    await world.cleanup();
  }
});
