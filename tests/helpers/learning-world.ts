import { randomUUID } from "node:crypto";

/**
 * Disposable-database fixture for lesson/course reward tests: one creator, one
 * published experience, one course and N lessons (default LEGACY_SELF_REPORTED),
 * plus learners created on demand. `cleanup` removes everything it created.
 */
export async function buildLearningWorld(options: { lessonRewards?: number[]; courseReward?: number } = {}) {
  const { default: prisma } = await import("../../src/lib/prisma");
  const key = randomUUID().replace(/-/g, "");
  const ownerUser = await prisma.user.create({ data: { email: `${key}-owner@example.test`, name: "Owner", role: "CREATOR" } });
  const profile = await prisma.creatorProfile.create({ data: { userId: ownerUser.id } });
  const experience = await prisma.experience.create({ data: { title: key, slug: key, creatorId: profile.id } });
  const course = await prisma.course.create({
    data: { experienceId: experience.id, title: `Course ${key}`, completionPointsReward: options.courseReward ?? 10 },
  });
  const rewards = options.lessonRewards ?? [5];
  const lessons = [];
  for (const [index, reward] of rewards.entries()) {
    lessons.push(
      await prisma.lesson.create({
        data: { courseId: course.id, title: `Lesson ${index + 1}`, sortOrder: index, completionPointsReward: reward },
      }),
    );
  }
  const userIds = [ownerUser.id];
  const sessionIds: string[] = [];
  let counter = 0;

  async function newUser(label = "learner", name: string | null = `Learner ${counter + 1}`) {
    counter += 1;
    const user = await prisma.user.create({ data: { email: `${key}-${label}-${counter}@example.test`, name } });
    userIds.push(user.id);
    return user;
  }

  /** A self-reported completion, with no award, exactly as a progress save would leave it. */
  async function complete(userId: string, lessonId: string) {
    await prisma.lessonProgress.create({ data: { userId, lessonId, isCompleted: true, completedAt: new Date(), lastPositionSeconds: 60 } });
  }

  async function anonSession() {
    const id = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "").slice(0, 16);
    await prisma.userSession.create({ data: { id, anonKey: id } });
    sessionIds.push(id);
    return id;
  }

  async function publish(lessonId: string, correctOptionIndex = 1, prompt = "Which one?") {
    const { publishCheckpoint } = await import("../../src/lib/learning-awards");
    return publishCheckpoint({
      lessonId,
      ownerUserId: ownerUser.id,
      prompt,
      options: ["Option A", "Option B", "Option C", "Option D"],
      correctOptionIndex,
    });
  }

  async function ledger(userId: string) {
    const rows = await prisma.pointTransaction.findMany({
      where: { userId },
      select: { points: true, type: true, reason: true, sourceType: true, sourceId: true, idempotencyKey: true },
      orderBy: { idempotencyKey: "asc" },
    });
    const account = await prisma.userPointAccount.findUnique({ where: { userId } });
    return {
      rows,
      keys: rows.map((row) => row.idempotencyKey),
      sum: rows.reduce((total, row) => total + row.points, 0),
      spendable: account?.spendablePoints ?? 0,
      lifetimeEarned: account?.lifetimeEarnedPoints ?? 0,
    };
  }

  async function cleanup() {
    const claims = await prisma.legacyRewardClaim.findMany({ where: { lesson: { courseId: course.id } }, select: { id: true } });
    await prisma.adminAuditEvent.deleteMany({ where: { targetId: { in: claims.map((claim) => claim.id) } } });
    await prisma.rateLimitCounter.deleteMany({ where: { OR: userIds.map((id) => ({ key: { startsWith: `checkpoint-attempt:${id}:` } })) } });
    await prisma.pointTransaction.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.lessonProgress.deleteMany({ where: { OR: [{ userId: { in: userIds } }, { sessionId: { in: sessionIds } }] } });
    await prisma.userSession.deleteMany({ where: { id: { in: sessionIds } } });
    await prisma.experience.delete({ where: { id: experience.id } });
    await prisma.creatorProfile.delete({ where: { id: profile.id } });
    await prisma.userPointAccount.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }

  return { prisma, key, ownerUser, profile, experience, course, lessons, newUser, complete, anonSession, publish, ledger, cleanup };
}

export type LearningWorld = Awaited<ReturnType<typeof buildLearningWorld>>;
