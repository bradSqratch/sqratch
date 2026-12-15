/**
 * Earned-completion reporting through the real credit path (disposable local PostgreSQL):
 * a checkpoint lesson's video finish and a wrong answer never count, the correct answer counts
 * once, and replays or retries never add a second completion.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { realDbTest } from "./helpers/real-db";
import { buildLearningWorld } from "./helpers/learning-world";

const { skipReason } = realDbTest("COMPLETED_AT_REAL_DB");

test("checkpoint credit is reported as one earned completion, only after the correct answer", { skip: skipReason }, async () => {
  const { creatorAnalyticsGetImpl } = await import("../src/app/api/creator/analytics/route");
  const { submitCheckpointAnswer, switchLessonToCheckpoint } = await import("../src/lib/learning-awards");
  const { raiseLessonProgress } = await import("../src/lib/lesson-progress");
  const w = await buildLearningWorld();
  const learner = await w.newUser("answerer");
  const [lesson] = w.lessons;
  try {
    const published = await w.publish(lesson.id, 1);
    await switchLessonToCheckpoint({ lessonId: lesson.id, ownerUserId: w.ownerUser.id });

    const report = async () => {
      const today = new Date().toISOString().slice(0, 10);
      const response = await creatorAnalyticsGetImpl(
        new NextRequest(`http://localhost/api/creator/analytics?dateFrom=${today}&dateTo=${today}`),
        async () => ({ userId: w.ownerUser.id, creatorProfile: w.profile }),
      );
      assert.equal(response.status, 200);
      const { data } = await response.json();
      return data.totals as { lessonsCompletedInPeriod: number; lessonsCurrentlyComplete: number; completionDateNotRecorded: number };
    };
    const answer = (selectedIndex: number) =>
      submitCheckpointAnswer({ userId: learner.id, lessonId: lesson.id, checkpointId: published.checkpointId, selectedIndex, isOwner: false });

    // The video reaches the end under the checkpoint policy: progress is saved, nothing is credited.
    const video = await raiseLessonProgress(w.prisma, { userId: learner.id }, { lessonId: lesson.id, lastPositionSeconds: 95, isCompleted: false });
    assert.equal(video.isCompleted, false);
    const finished = await report();
    assert.equal(finished.lessonsCompletedInPeriod, 0, "a video finish is not an earned completion");
    assert.equal(finished.lessonsCurrentlyComplete, 0);

    // An incorrect answer does not credit it.
    await answer(0);
    assert.equal((await report()).lessonsCompletedInPeriod, 0);

    // The correct answer credits exactly once, dated now, with no analytics event involved.
    await answer(1);
    const credited = await report();
    assert.equal(credited.lessonsCompletedInPeriod, 1);
    assert.equal(credited.lessonsCurrentlyComplete, 1);
    assert.equal(credited.completionDateNotRecorded, 0);
    assert.equal(await w.prisma.analyticsEvent.count({ where: { lessonId: lesson.id } }), 0, "credit must not depend on telemetry");

    // Replays, repeated answers, retried saves and a later wrong answer change nothing.
    await answer(1).catch(() => undefined);
    await answer(0).catch(() => undefined);
    await raiseLessonProgress(w.prisma, { userId: learner.id }, { lessonId: lesson.id, lastPositionSeconds: 10, isCompleted: false });
    await Promise.all([answer(1), answer(1)].map((attempt) => attempt.catch(() => undefined)));
    const again = await report();
    assert.equal(again.lessonsCompletedInPeriod, 1);
    assert.equal(again.lessonsCurrentlyComplete, 1);
    const rows = await w.prisma.lessonProgress.findMany({ where: { lessonId: lesson.id, userId: learner.id } });
    assert.equal(rows.length, 1);
    assert.ok(rows[0].completedAt, "first credit time is recorded");
  } finally {
    await w.cleanup();
  }
});
