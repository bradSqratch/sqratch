import { test } from "node:test";
import assert from "node:assert/strict";
import { realDbTest } from "./helpers/real-db";
import { buildLearningWorld, type LearningWorld } from "./helpers/learning-world";

const { skipReason } = realDbTest("LEARNING_AWARDS_REAL_DB");

async function svc() {
  return import("../src/lib/learning-awards");
}

const lessonKey = (id: string) => `lesson-completion:${id}`;
const courseKey = (id: string) => `course-completion:${id}`;

/** A world whose single lesson (reward 5) is switched to CHECKPOINT; the course pays 10. */
async function checkpointWorld(options: { lessonRewards?: number[]; courseReward?: number } = {}) {
  const world = await buildLearningWorld(options);
  const { switchLessonToCheckpoint } = await svc();
  const published = [];
  for (const lesson of world.lessons) {
    published.push(await world.publish(lesson.id, 1));
    await switchLessonToCheckpoint({ lessonId: lesson.id, ownerUserId: world.ownerUser.id });
  }
  return { world, published };
}

async function answer(world: LearningWorld, userId: string, lessonId: string, checkpointId: string, selectedIndex: number, isOwner = false) {
  const { submitCheckpointAnswer } = await svc();
  return submitCheckpointAnswer({ userId, lessonId, checkpointId, selectedIndex, isOwner });
}

// ---------------------------------------------------------------------------
// Priority 2: concurrent settles
// ---------------------------------------------------------------------------

test("10 parallel lesson and course settles produce one ledger row each, nothing throws, and the account equals the ledger", { skip: skipReason }, async () => {
  const { settleLessonAward, settleCourseAward } = await svc();
  const world = await buildLearningWorld({ lessonRewards: [5], courseReward: 10 });
  try {
    const learner = await world.newUser();
    await world.complete(learner.id, world.lessons[0].id);
    const lessonResults = await Promise.all(Array.from({ length: 10 }, () => settleLessonAward({ userId: learner.id, lessonId: world.lessons[0].id })));
    assert.equal(lessonResults.filter((r) => r.status === "AWARDED").length, 1);
    assert.ok(lessonResults.every((r) => r.status === "AWARDED" || r.status === "DUPLICATE"));
    const courseResults = await Promise.all(Array.from({ length: 10 }, () => settleCourseAward({ userId: learner.id, courseId: world.course.id })));
    assert.equal(courseResults.filter((r) => r.status === "AWARDED").length, 1);
    assert.ok(courseResults.every((r) => r.status === "AWARDED" || r.status === "DUPLICATE"));
    const ledger = await world.ledger(learner.id);
    assert.deepEqual(ledger.keys, [courseKey(world.course.id), lessonKey(world.lessons[0].id)]);
    assert.equal(ledger.spendable, ledger.sum);
    assert.equal(ledger.sum, 15);
    assert.equal(await world.prisma.courseQualification.count({ where: { userId: learner.id } }), 1);
  } finally {
    await world.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Priority 3: concurrent answers
// ---------------------------------------------------------------------------

test("10 parallel correct answers give one qualification, one lesson row and one course row", { skip: skipReason }, async () => {
  const { world, published } = await checkpointWorld({ lessonRewards: [5], courseReward: 10 });
  try {
    const learner = await world.newUser();
    const lessonId = world.lessons[0].id;
    const results = await Promise.all(Array.from({ length: 10 }, () => answer(world, learner.id, lessonId, published[0].checkpointId, 1)));
    for (const r of results) assert.ok(["CORRECT", "ALREADY_QUALIFIED", "RATE_LIMITED"].includes(r.result), r.result);
    assert.ok(results.some((r) => r.result === "CORRECT"));
    assert.equal(await world.prisma.lessonQualification.count({ where: { userId: learner.id, lessonId } }), 1);
    const ledger = await world.ledger(learner.id);
    assert.deepEqual(ledger.keys, [courseKey(world.course.id), lessonKey(lessonId)]);
    assert.equal(ledger.spendable, 15);
    assert.equal(ledger.spendable, ledger.sum);
    assert.ok((await world.prisma.lessonCheckpointAttempt.count({ where: { userId: learner.id } })) <= 3);
    // The correct answer also completed the lesson, so course progress sees it.
    assert.equal(await world.prisma.lessonProgress.count({ where: { userId: learner.id, lessonId, isCompleted: true } }), 1);
  } finally {
    await world.cleanup();
  }
});

test("10 parallel wrong answers record exactly 3 attempts and 7 are rate limited; the window resets and answers never leak", { skip: skipReason }, async () => {
  const { world, published } = await checkpointWorld();
  try {
    const learner = await world.newUser();
    const lessonId = world.lessons[0].id;
    const results = await Promise.all(Array.from({ length: 10 }, () => answer(world, learner.id, lessonId, published[0].checkpointId, 0)));
    assert.equal(results.filter((r) => r.result === "INCORRECT").length, 3);
    const limited = results.filter((r) => r.result === "RATE_LIMITED");
    assert.equal(limited.length, 7);
    assert.ok(limited.every((r) => r.retryAt instanceof Date && r.retryAt.getTime() > Date.now()));
    assert.equal(await world.prisma.lessonCheckpointAttempt.count({ where: { userId: learner.id, lessonId } }), 3);
    assert.equal((await world.ledger(learner.id)).rows.length, 0);

    // Even the correct answer is refused while limited (the limit is on attempts, not on being wrong).
    assert.equal((await answer(world, learner.id, lessonId, published[0].checkpointId, 1)).result, "RATE_LIMITED");

    // Fixed window: once it ends the learner may try again.
    await world.prisma.rateLimitCounter.updateMany({ where: { key: `checkpoint-attempt:${learner.id}:${lessonId}` }, data: { resetAt: new Date(Date.now() - 1000) } });
    const retry = await answer(world, learner.id, lessonId, published[0].checkpointId, 1);
    assert.equal(retry.result, "CORRECT");

    // No result a learner can receive carries the answer or the selected option.
    const serialized = JSON.stringify([...results, retry]);
    assert.doesNotMatch(serialized, /correctOptionIndex|selectedIndex|Option B/);
  } finally {
    await world.cleanup();
  }
});

test("the attempt limit is per learner and per lesson, and a republished version does not reset it", { skip: skipReason }, async () => {
  const world = await buildLearningWorld({ lessonRewards: [5, 5], courseReward: 0 });
  const { switchLessonToCheckpoint } = await svc();
  try {
    const [a, b] = world.lessons;
    const v1 = await world.publish(a.id, 1);
    const other = await world.publish(b.id, 1);
    await switchLessonToCheckpoint({ lessonId: a.id, ownerUserId: world.ownerUser.id });
    await switchLessonToCheckpoint({ lessonId: b.id, ownerUserId: world.ownerUser.id });
    const learner = await world.newUser();
    const stranger = await world.newUser();
    for (let i = 0; i < 3; i += 1) assert.equal((await answer(world, learner.id, a.id, v1.checkpointId, 0)).result, "INCORRECT");
    const v2 = await world.publish(a.id, 2);
    assert.equal(v2.version, 2);
    assert.equal((await answer(world, learner.id, a.id, v2.checkpointId, 0)).result, "RATE_LIMITED");
    // Another lesson and another learner have their own windows.
    assert.equal((await answer(world, learner.id, b.id, other.checkpointId, 0)).result, "INCORRECT");
    assert.equal((await answer(world, stranger.id, a.id, v2.checkpointId, 0)).result, "INCORRECT");
  } finally {
    await world.cleanup();
  }
});

test("checkpoint rules: stale version, already qualified, owner, policy and range", { skip: skipReason }, async () => {
  const { LearningAwardError } = await svc();
  const { world, published } = await checkpointWorld();
  try {
    const lessonId = world.lessons[0].id;
    const learner = await world.newUser();
    const v2 = await world.publish(lessonId, 2);
    // A v1 answer is never graded against v2 and consumes no attempt.
    assert.equal((await answer(world, learner.id, lessonId, published[0].checkpointId, 1)).result, "CHECKPOINT_CHANGED");
    assert.equal(await world.prisma.lessonCheckpointAttempt.count({ where: { userId: learner.id } }), 0);
    assert.equal(await world.prisma.rateLimitCounter.count({ where: { key: { startsWith: `checkpoint-attempt:${learner.id}:` } } }), 0);
    // Out of range is an input error and consumes nothing.
    await assert.rejects(answer(world, learner.id, lessonId, v2.checkpointId, 9), (e: unknown) => e instanceof LearningAwardError && e.code === "INVALID_INPUT");
    assert.equal(await world.prisma.rateLimitCounter.count({ where: { key: { startsWith: `checkpoint-attempt:${learner.id}:` } } }), 0);

    // The owner can try it: graded, but no attempt, counter, qualification or points.
    assert.equal((await answer(world, world.ownerUser.id, lessonId, v2.checkpointId, 2, true)).result, "CORRECT");
    assert.equal((await answer(world, world.ownerUser.id, lessonId, v2.checkpointId, 0, true)).result, "INCORRECT");
    assert.equal(await world.prisma.lessonCheckpointAttempt.count({ where: { userId: world.ownerUser.id } }), 0);
    assert.equal(await world.prisma.lessonQualification.count({ where: { userId: world.ownerUser.id } }), 0);
    assert.equal((await world.ledger(world.ownerUser.id)).rows.length, 0);

    // Qualify; a repeat is ALREADY_QUALIFIED, records no attempt and pays nothing twice.
    assert.equal((await answer(world, learner.id, lessonId, v2.checkpointId, 2)).result, "CORRECT");
    const attempts = await world.prisma.lessonCheckpointAttempt.count({ where: { userId: learner.id } });
    assert.equal((await answer(world, learner.id, lessonId, v2.checkpointId, 0)).result, "ALREADY_QUALIFIED");
    assert.equal(await world.prisma.lessonCheckpointAttempt.count({ where: { userId: learner.id } }), attempts);
    assert.equal((await world.ledger(learner.id)).rows.length, 2);
  } finally {
    await world.cleanup();
  }

  // A lesson that is still LEGACY does not accept answers.
  const legacy = await buildLearningWorld();
  try {
    const cp = await legacy.publish(legacy.lessons[0].id, 1);
    const learner = await legacy.newUser();
    await assert.rejects(answer(legacy, learner.id, legacy.lessons[0].id, cp.checkpointId, 1), (e: unknown) => e instanceof LearningAwardError && e.code === "CONFLICT");
    const state = await (await svc()).getLearnerLessonState({ userId: learner.id, lessonId: legacy.lessons[0].id });
    assert.equal(state.participationPolicy, "LEGACY_SELF_REPORTED");
  } finally {
    await legacy.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Priority 4: switch versus award, atomicity
// ---------------------------------------------------------------------------

test("switch versus award race: each completer is either paid or has one claim, never both and never neither", { skip: skipReason }, async () => {
  const { settleLessonAward, switchLessonToCheckpoint } = await svc();
  for (let round = 0; round < 6; round += 1) {
    const world = await buildLearningWorld({ lessonRewards: [5], courseReward: 0 });
    try {
      const lessonId = world.lessons[0].id;
      await world.publish(lessonId, 1);
      const users = [await world.newUser(), await world.newUser(), await world.newUser(), await world.newUser()];
      for (const user of users) await world.complete(user.id, lessonId);
      const [switched] = await Promise.all([
        switchLessonToCheckpoint({ lessonId, ownerUserId: world.ownerUser.id }),
        ...users.map((user) => settleLessonAward({ userId: user.id, lessonId })),
      ]);
      assert.equal(switched.alreadySwitched, false);
      for (const user of users) {
        const paid = (await world.ledger(user.id)).keys.includes(lessonKey(lessonId));
        const claims = await world.prisma.legacyRewardClaim.count({ where: { userId: user.id, lessonId } });
        assert.equal(Number(paid) + claims, 1, `round ${round}: paid=${paid} claims=${claims}`);
      }
      assert.equal(switched.claimsCreated, await world.prisma.legacyRewardClaim.count({ where: { lessonId } }));
    } finally {
      await world.cleanup();
    }
  }
});

test("a switch that fails part way leaves no claims and the lesson still LEGACY; the retry succeeds", { skip: skipReason }, async () => {
  const { switchLessonToCheckpoint } = await svc();
  const world = await buildLearningWorld({ lessonRewards: [5], courseReward: 0 });
  const lessonId = world.lessons[0].id;
  const fn = `fail_claim_${world.key}`;
  try {
    await world.publish(lessonId, 1);
    const learner = await world.newUser();
    await world.complete(learner.id, lessonId);
    // Disposable database only: fail the claim insert, which happens after the policy update, scoped to this lesson.
    await world.prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$ BEGIN IF NEW."lessonId" = '${lessonId}' THEN RAISE EXCEPTION 'forced claim failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await world.prisma.$executeRawUnsafe(`CREATE TRIGGER ${fn} BEFORE INSERT ON "LegacyRewardClaim" FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
    await assert.rejects(switchLessonToCheckpoint({ lessonId, ownerUserId: world.ownerUser.id }));
    await world.prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fn} ON "LegacyRewardClaim"`);
    const lesson = await world.prisma.lesson.findUniqueOrThrow({ where: { id: lessonId } });
    assert.equal(lesson.participationPolicy, "LEGACY_SELF_REPORTED");
    assert.equal(lesson.participationPolicyChangedAt, null);
    assert.equal(await world.prisma.legacyRewardClaim.count({ where: { lessonId } }), 0);

    assert.deepEqual(await switchLessonToCheckpoint({ lessonId, ownerUserId: world.ownerUser.id }), { alreadySwitched: false, claimsCreated: 1 });
  } finally {
    await world.prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fn} ON "LegacyRewardClaim"`);
    await world.prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
    await world.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Priority 5: claim filters and switch rules
// ---------------------------------------------------------------------------

test("switch creates claims only for unpaid non-owner signed-in completers, once, and never changes other lessons", { skip: skipReason }, async () => {
  const { switchLessonToCheckpoint, settleLessonAward, LearningAwardError } = await svc();
  const world = await buildLearningWorld({ lessonRewards: [5, 5, 0], courseReward: 0 });
  try {
    const [target, untouched, zero] = world.lessons;
    const unpaid = [await world.newUser(), await world.newUser(), await world.newUser()];
    const paid = await world.newUser();
    for (const user of [...unpaid, paid, world.ownerUser]) await world.complete(user.id, target.id);
    await world.complete(unpaid[0].id, zero.id);
    const session = await world.anonSession();
    await world.prisma.lessonProgress.create({ data: { sessionId: session, lessonId: target.id, isCompleted: true } });
    const incomplete = await world.newUser();
    await world.prisma.lessonProgress.create({ data: { userId: incomplete.id, lessonId: target.id, isCompleted: false } });
    assert.equal((await settleLessonAward({ userId: paid.id, lessonId: target.id })).status, "AWARDED");

    // Not the owner, and no checkpoint published yet.
    const stranger = await world.prisma.user.create({ data: { email: `${world.key}-stranger@example.test`, role: "CREATOR" } });
    try {
      await assert.rejects(switchLessonToCheckpoint({ lessonId: target.id, ownerUserId: stranger.id }), (e: unknown) => e instanceof LearningAwardError && e.code === "NOT_FOUND");
    } finally {
      await world.prisma.user.delete({ where: { id: stranger.id } });
    }
    await assert.rejects(switchLessonToCheckpoint({ lessonId: target.id, ownerUserId: world.ownerUser.id }), (e: unknown) => e instanceof LearningAwardError && e.code === "CONFLICT");
    assert.equal((await world.prisma.lesson.findUniqueOrThrow({ where: { id: target.id } })).participationPolicy, "LEGACY_SELF_REPORTED");

    await world.publish(target.id, 1);
    await world.publish(zero.id, 1);
    assert.deepEqual(await switchLessonToCheckpoint({ lessonId: target.id, ownerUserId: world.ownerUser.id }), { alreadySwitched: false, claimsCreated: 3 });
    const claims = await world.prisma.legacyRewardClaim.findMany({ where: { lessonId: target.id } });
    assert.equal(claims.length, 3);
    assert.deepEqual([...new Set(claims.map((c) => c.status))], ["PENDING_REVIEW"]);
    assert.ok(claims.every((c) => c.completedAt !== null));
    assert.deepEqual(new Set(claims.map((c) => c.userId)), new Set(unpaid.map((u) => u.id)));

    assert.deepEqual(await switchLessonToCheckpoint({ lessonId: target.id, ownerUserId: world.ownerUser.id }), { alreadySwitched: true, claimsCreated: 0 });
    assert.equal(await world.prisma.legacyRewardClaim.count({ where: { lessonId: target.id } }), 3);

    // A reward of 0 still records the claim, hidden from the queue until there is a reward.
    // Other lessons keep their policy.
    const { listLegacyRewardClaims } = await svc();
    const queued = async () => (await listLegacyRewardClaims({ limit: 50 })).data.filter((row) => row.lesson.id === zero.id).length;
    assert.deepEqual(await switchLessonToCheckpoint({ lessonId: zero.id, ownerUserId: world.ownerUser.id }), { alreadySwitched: false, claimsCreated: 1 });
    assert.equal(await queued(), 0);
    await world.prisma.lesson.update({ where: { id: zero.id }, data: { completionPointsReward: 100 } });
    assert.equal(await queued(), 1);
    assert.equal((await world.prisma.lesson.findUniqueOrThrow({ where: { id: untouched.id } })).participationPolicy, "LEGACY_SELF_REPORTED");
    assert.equal(await world.prisma.legacyRewardClaim.count({ where: { lessonId: untouched.id } }), 0);
  } finally {
    await world.cleanup();
  }
});

test("publishing retires the previous version, keeps one live version and validates input", { skip: skipReason }, async () => {
  const { publishCheckpoint, getCreatorCheckpoint, getPublicCheckpoint, LearningAwardError } = await svc();
  const world = await buildLearningWorld();
  try {
    const lessonId = world.lessons[0].id;
    const base = { lessonId, ownerUserId: world.ownerUser.id };
    const bad = [
      { prompt: "", options: ["a", "b"], correctOptionIndex: 0 },
      { prompt: "q", options: ["a"], correctOptionIndex: 0 },
      { prompt: "q", options: ["a", "b", "c", "d", "e", "f", "g"], correctOptionIndex: 0 },
      { prompt: "q", options: ["a", "A"], correctOptionIndex: 0 },
      { prompt: "q", options: ["a", " "], correctOptionIndex: 0 },
      { prompt: "q", options: ["a", "b"], correctOptionIndex: 2 },
      { prompt: "q", options: ["a", "b"], correctOptionIndex: 0.5 },
    ];
    for (const input of bad) {
      await assert.rejects(publishCheckpoint({ ...base, ...input }), (e: unknown) => e instanceof LearningAwardError && e.code === "INVALID_INPUT");
    }
    const first = await world.publish(lessonId, 0);
    const second = await world.publish(lessonId, 3, "Second?");
    assert.deepEqual([first.version, second.version], [1, 2]);
    assert.equal(await world.prisma.lessonCheckpoint.count({ where: { lessonId, retiredAt: null } }), 1);
    const creator = await getCreatorCheckpoint(base);
    assert.equal(creator?.versionCount, 2);
    assert.equal(creator?.current?.version, 2);
    assert.equal(creator?.current?.correctOptionIndex, 3);
    const learnerView = await getPublicCheckpoint(lessonId);
    assert.deepEqual(Object.keys(learnerView ?? {}).sort(), ["id", "options", "prompt", "version"]);
    assert.equal(await getCreatorCheckpoint({ lessonId, ownerUserId: "someone-else" }), null);
    // The retired version is kept, unchanged.
    const retired = await world.prisma.lessonCheckpoint.findUniqueOrThrow({ where: { id: first.checkpointId }, include: { answer: true } });
    assert.equal(retired.prompt, "Which one?");
    assert.equal(retired.answer?.correctOptionIndex, 0);
    assert.notEqual(retired.retiredAt, null);
  } finally {
    await world.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Priority 6: grant / decline / supersede
// ---------------------------------------------------------------------------

async function claimWorld(options: { lessonRewards?: number[]; courseReward?: number } = {}) {
  const world = await buildLearningWorld(options);
  const lessonId = world.lessons[0].id;
  const learner = await world.newUser("claimant", "Casey Learner");
  await world.complete(learner.id, lessonId);
  await world.publish(lessonId, 1);
  const { switchLessonToCheckpoint } = await svc();
  await switchLessonToCheckpoint({ lessonId, ownerUserId: world.ownerUser.id });
  const claim = await world.prisma.legacyRewardClaim.findFirstOrThrow({ where: { lessonId, userId: learner.id } });
  const admin = await world.newUser("admin");
  return { world, lessonId, learner, claim, admin };
}

const auditFor = (world: LearningWorld, claimId: string) => world.prisma.adminAuditEvent.findMany({ where: { targetId: claimId }, orderBy: { createdAt: "asc" } });

test("granting pays under the legacy key with an audit row in the same transaction; a double or concurrent grant pays once", { skip: skipReason }, async () => {
  const { decideLegacyRewardClaim } = await svc();
  const { world, lessonId, learner, claim, admin } = await claimWorld();
  try {
    const results = await Promise.all([
      decideLegacyRewardClaim({ claimId: claim.id, actorId: admin.id, decision: "GRANT" }),
      decideLegacyRewardClaim({ claimId: claim.id, actorId: admin.id, decision: "GRANT" }),
      decideLegacyRewardClaim({ claimId: claim.id, actorId: admin.id, decision: "GRANT" }),
    ]);
    assert.ok(results.every((r) => r.status === "GRANTED"));
    assert.equal(results.filter((r) => !r.alreadyDecided).length, 1);
    const ledger = await world.ledger(learner.id);
    assert.deepEqual(ledger.keys, [lessonKey(lessonId)]);
    assert.equal(ledger.spendable, 5);
    const stored = await world.prisma.legacyRewardClaim.findUniqueOrThrow({ where: { id: claim.id } });
    assert.equal(stored.status, "GRANTED");
    assert.equal(stored.decidedById, admin.id);
    assert.ok(stored.pointTransactionId && stored.decidedAt);
    const audit = await auditFor(world, claim.id);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action, "legacy_reward_claim.grant");
    assert.equal(audit[0].actorId, admin.id);
    assert.equal(audit[0].targetType, "LegacyRewardClaim");
    assert.equal((audit[0].after as { pointTransactionId?: string }).pointTransactionId, stored.pointTransactionId);
    assert.doesNotMatch(JSON.stringify(audit[0]), /example\.test|Casey/);
    // A later grant changes nothing.
    assert.equal((await decideLegacyRewardClaim({ claimId: claim.id, actorId: admin.id, decision: "GRANT" })).alreadyDecided, true);
    assert.equal((await world.ledger(learner.id)).rows.length, 1);
    assert.equal((await auditFor(world, claim.id)).length, 1);
  } finally {
    await world.cleanup();
  }
});

test("a grant racing the learner's own payout pays once and leaves the claim granted or superseded", { skip: skipReason }, async () => {
  const { decideLegacyRewardClaim, settleLessonAward } = await svc();
  for (let round = 0; round < 4; round += 1) {
    const { world, lessonId, learner, claim, admin } = await claimWorld();
    try {
      const checkpoint = await world.prisma.lessonCheckpoint.findFirstOrThrow({ where: { lessonId, retiredAt: null } });
      await world.prisma.lessonQualification.create({ data: { userId: learner.id, lessonId, checkpointId: checkpoint.id, checkpointVersion: 1 } });
      const [decision, settled] = await Promise.all([
        decideLegacyRewardClaim({ claimId: claim.id, actorId: admin.id, decision: "GRANT" }),
        settleLessonAward({ userId: learner.id, lessonId }),
      ]);
      assert.ok(["GRANTED", "SUPERSEDED"].includes(decision.status), decision.status);
      assert.ok(["AWARDED", "DUPLICATE"].includes(settled.status), settled.status);
      assert.deepEqual((await world.ledger(learner.id)).keys, [lessonKey(lessonId)]);
      const status = (await world.prisma.legacyRewardClaim.findUniqueOrThrow({ where: { id: claim.id } })).status;
      assert.ok(["GRANTED", "SUPERSEDED"].includes(status), status);
    } finally {
      await world.cleanup();
    }
  }
});

test("declining requires a reason, writes an audit row and pays nothing", { skip: skipReason }, async () => {
  const { decideLegacyRewardClaim, LearningAwardError } = await svc();
  const { world, learner, claim, admin } = await claimWorld();
  try {
    for (const reason of [undefined, "", "   "]) {
      await assert.rejects(decideLegacyRewardClaim({ claimId: claim.id, actorId: admin.id, decision: "DECLINE", reason }), (e: unknown) => e instanceof LearningAwardError && e.code === "INVALID_INPUT");
    }
    assert.equal((await world.prisma.legacyRewardClaim.findUniqueOrThrow({ where: { id: claim.id } })).status, "PENDING_REVIEW");
    const declined = await decideLegacyRewardClaim({ claimId: claim.id, actorId: admin.id, decision: "DECLINE", reason: "Completion was not verified." });
    assert.equal(declined.status, "DECLINED");
    const audit = await auditFor(world, claim.id);
    assert.deepEqual(audit.map((row) => [row.action, row.reason]), [["legacy_reward_claim.decline", "Completion was not verified."]]);
    assert.equal((await world.ledger(learner.id)).rows.length, 0);
    // A decided claim cannot be flipped to a grant.
    const again = await decideLegacyRewardClaim({ claimId: claim.id, actorId: admin.id, decision: "GRANT" });
    assert.deepEqual([again.status, again.alreadyDecided], ["DECLINED", true]);
    assert.equal((await world.ledger(learner.id)).rows.length, 0);
    await assert.rejects(decideLegacyRewardClaim({ claimId: "missing", actorId: admin.id, decision: "GRANT" }), (e: unknown) => e instanceof LearningAwardError && e.code === "NOT_FOUND");
  } finally {
    await world.cleanup();
  }
});

test("a claim is superseded, with zero new ledger rows, when the learner qualifies or is already paid", { skip: skipReason }, async () => {
  const { decideLegacyRewardClaim } = await svc();
  // (a) the learner answers the checkpoint: paid at the current reward and the pending claim is closed.
  const a = await claimWorld();
  try {
    const checkpoint = (await a.world.prisma.lessonCheckpoint.findFirstOrThrow({ where: { lessonId: a.lessonId, retiredAt: null } })).id;
    assert.equal((await answer(a.world, a.learner.id, a.lessonId, checkpoint, 1)).result, "CORRECT");
    assert.equal((await a.world.prisma.legacyRewardClaim.findUniqueOrThrow({ where: { id: a.claim.id } })).status, "SUPERSEDED");
    const rows = (await a.world.ledger(a.learner.id)).rows.length;
    const decision = await decideLegacyRewardClaim({ claimId: a.claim.id, actorId: a.admin.id, decision: "GRANT" });
    assert.deepEqual([decision.status, decision.alreadyDecided], ["SUPERSEDED", true]);
    assert.equal((await a.world.ledger(a.learner.id)).rows.length, rows);
  } finally {
    await a.world.cleanup();
  }
  // (b) the ledger key already exists while the claim is still pending: the decision supersedes and audits it.
  const b = await claimWorld();
  try {
    await b.world.prisma.pointTransaction.create({
      data: { userId: b.learner.id, points: 5, type: "EARN", reason: "BONUS", sourceType: "LESSON_COMPLETION", sourceId: b.lessonId, idempotencyKey: lessonKey(b.lessonId) },
    });
    const decision = await decideLegacyRewardClaim({ claimId: b.claim.id, actorId: b.admin.id, decision: "GRANT" });
    assert.equal(decision.status, "SUPERSEDED");
    assert.equal((await b.world.prisma.pointTransaction.count({ where: { userId: b.learner.id } })), 1);
    assert.deepEqual((await auditFor(b.world, b.claim.id)).map((row) => row.action), ["legacy_reward_claim.supersede"]);
  } finally {
    await b.world.cleanup();
  }
});

test("inactive content or a zero reward give a conflict and the claim stays pending; a grant pays the current reward, raised or lowered", { skip: skipReason }, async () => {
  const { decideLegacyRewardClaim, LearningAwardError } = await svc();
  const { world, lessonId, learner, claim, admin } = await claimWorld({ lessonRewards: [5], courseReward: 0 });
  const conflict = (e: unknown) => e instanceof LearningAwardError && e.code === "CONFLICT";
  const grant = () => decideLegacyRewardClaim({ claimId: claim.id, actorId: admin.id, decision: "GRANT" });
  const status = async () => (await world.prisma.legacyRewardClaim.findUniqueOrThrow({ where: { id: claim.id } })).status;
  try {
    await world.prisma.lesson.update({ where: { id: lessonId }, data: { completionPointsReward: 0 } });
    await assert.rejects(grant(), conflict);
    await world.prisma.lesson.update({ where: { id: lessonId }, data: { completionPointsReward: 5 } });
    await world.prisma.experience.update({ where: { id: world.experience.id }, data: { isActive: false } });
    await assert.rejects(grant(), conflict);
    await world.prisma.experience.update({ where: { id: world.experience.id }, data: { isActive: true } });
    await world.prisma.course.update({ where: { id: world.course.id }, data: { isActive: false } });
    await assert.rejects(grant(), conflict);
    await world.prisma.course.update({ where: { id: world.course.id }, data: { isActive: true } });
    await world.prisma.lesson.update({ where: { id: lessonId }, data: { isActive: false } });
    await assert.rejects(grant(), conflict);
    await world.prisma.lesson.update({ where: { id: lessonId }, data: { isActive: true } });
    assert.equal(await status(), "PENDING_REVIEW");
    assert.equal((await world.ledger(learner.id)).rows.length, 0);
    assert.equal((await auditFor(world, claim.id)).length, 0);
    // Raised since the switch: the grant pays what the lesson awards now.
    await world.prisma.lesson.update({ where: { id: lessonId }, data: { completionPointsReward: 9 } });
    assert.equal((await grant()).status, "GRANTED");
    assert.equal((await world.ledger(learner.id)).spendable, 9);
  } finally {
    await world.cleanup();
  }
  const lowered = await claimWorld({ lessonRewards: [5], courseReward: 0 });
  try {
    await lowered.world.prisma.lesson.update({ where: { id: lowered.lessonId }, data: { completionPointsReward: 2 } });
    await decideLegacyRewardClaim({ claimId: lowered.claim.id, actorId: lowered.admin.id, decision: "GRANT" });
    assert.equal((await lowered.world.ledger(lowered.learner.id)).spendable, 2);
  } finally {
    await lowered.world.cleanup();
  }
});

test("a paid amount never changes; an unpaid completer and a new learner get the current reward", { skip: skipReason }, async () => {
  const { settleLessonAward, settleOutstandingLearningAwards } = await svc();
  const world = await buildLearningWorld({ lessonRewards: [50], courseReward: 0 });
  try {
    const lessonId = world.lessons[0].id;
    const paid = await world.newUser("paid");
    const unpaid = await world.newUser("unpaid");
    await world.complete(paid.id, lessonId);
    await settleLessonAward({ userId: paid.id, lessonId });
    await world.complete(unpaid.id, lessonId);
    await world.prisma.lesson.update({ where: { id: lessonId }, data: { completionPointsReward: 100 } });
    const later = await world.newUser("later");
    await world.complete(later.id, lessonId);
    for (const user of [paid, unpaid, later]) await settleOutstandingLearningAwards(user.id);
    assert.deepEqual(
      await Promise.all([paid, unpaid, later].map(async (u) => (await world.ledger(u.id)).spendable)),
      [50, 100, 100],
    );
    // Lowering it takes nothing back.
    await world.prisma.lesson.update({ where: { id: lessonId }, data: { completionPointsReward: 1 } });
    for (const user of [paid, unpaid, later]) assert.equal(await settleOutstandingLearningAwards(user.id), 0);
    assert.equal((await world.ledger(unpaid.id)).spendable, 100);
    assert.equal((await world.ledger(unpaid.id)).rows.length, 1);
  } finally {
    await world.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Priority 7: course rule
// ---------------------------------------------------------------------------

test("course rule: completions made before a switch count, paid or not, and never pay a lesson or a course twice", { skip: skipReason }, async () => {
  const { settleCourseAward, settleLessonAward, switchLessonToCheckpoint, decideLegacyRewardClaim } = await svc();
  const world = await buildLearningWorld({ lessonRewards: [5, 5], courseReward: 10 });
  try {
    const [l1, l2] = world.lessons;
    await world.publish(l1.id, 1);
    await world.publish(l2.id, 1);
    const paidFirst = await world.newUser("paid-first");
    const claimant = await world.newUser("claimant");
    const decliner = await world.newUser("decliner");
    for (const user of [paidFirst, claimant, decliner]) await world.complete(user.id, l2.id);
    for (const user of [paidFirst, claimant, decliner]) await world.complete(user.id, l1.id);
    // paidFirst was paid for both lessons under the legacy rule before the switch; the others were not.
    await settleLessonAward({ userId: paidFirst.id, lessonId: l1.id });
    await settleLessonAward({ userId: paidFirst.id, lessonId: l2.id });
    // l2 stays legacy for everyone; l1 is switched.
    await switchLessonToCheckpoint({ lessonId: l1.id, ownerUserId: world.ownerUser.id });

    assert.equal((await settleCourseAward({ userId: paidFirst.id, courseId: world.course.id })).status, "AWARDED");
    const evidence = await world.prisma.courseQualification.findUniqueOrThrow({ where: { uq_course_qual: { userId: paidFirst.id, courseId: world.course.id } } });
    assert.deepEqual(
      (evidence.lessonIds as Array<{ lessonId: string; basis: string }>).map((e) => [e.lessonId === l1.id ? "L1" : "L2", e.basis]).sort(),
      [["L1", "LEDGER"], ["L2", "PROGRESS"]],
    );

    // Unpaid completions from before the switch count for the course; the switch itself paid nothing.
    const [claimantClaim, declinerClaim] = await Promise.all([claimant, decliner].map((u) => world.prisma.legacyRewardClaim.findFirstOrThrow({ where: { userId: u.id, lessonId: l1.id } })));
    assert.equal((await world.ledger(claimant.id)).rows.length, 0);
    await decideLegacyRewardClaim({ claimId: declinerClaim.id, actorId: world.ownerUser.id, decision: "DECLINE", reason: "No." });
    for (const user of [claimant, decliner]) {
      assert.equal((await settleCourseAward({ userId: user.id, courseId: world.course.id })).status, "AWARDED");
      assert.deepEqual((await world.ledger(user.id)).keys, [courseKey(world.course.id)]);
    }

    // A later grant pays the lesson once, and the course is not paid again.
    await decideLegacyRewardClaim({ claimId: claimantClaim.id, actorId: world.ownerUser.id, decision: "GRANT" });
    assert.equal((await settleCourseAward({ userId: claimant.id, courseId: world.course.id })).status, "DUPLICATE");
    assert.deepEqual((await world.ledger(claimant.id)).keys, [courseKey(world.course.id), lessonKey(l1.id)]);

    // Partly done before the switch (only L1), then finishes the rest: counts.
    // A new learner whose only L1 evidence is a time after the switch: does not.
    const partial = await world.newUser("partial");
    await world.prisma.lessonProgress.create({ data: { userId: partial.id, lessonId: l1.id, isCompleted: true, completedAt: null } });
    assert.equal((await settleCourseAward({ userId: partial.id, courseId: world.course.id })).status, "NOT_ELIGIBLE");
    await world.complete(partial.id, l2.id);
    assert.equal((await settleCourseAward({ userId: partial.id, courseId: world.course.id })).status, "AWARDED");
    const fresh = await world.newUser("fresh");
    await world.complete(fresh.id, l1.id);
    await world.complete(fresh.id, l2.id);
    assert.equal((await settleCourseAward({ userId: fresh.id, courseId: world.course.id })).status, "NOT_ELIGIBLE");
    assert.equal(await world.prisma.courseQualification.count({ where: { userId: fresh.id } }), 0);

    // The owner gets nothing, and an existing course key writes no evidence row.
    assert.equal((await settleCourseAward({ userId: world.ownerUser.id, courseId: world.course.id })).status, "OWNER");
    assert.equal((await settleLessonAward({ userId: world.ownerUser.id, lessonId: l1.id })).status, "OWNER");
    assert.equal((await world.ledger(world.ownerUser.id)).rows.length, 0);
    const historical = await world.newUser("historical");
    await world.complete(historical.id, l1.id);
    await world.complete(historical.id, l2.id);
    await world.prisma.pointTransaction.create({
      data: { userId: historical.id, points: 10, type: "EARN", reason: "BONUS", sourceType: "COURSE_COMPLETION", sourceId: world.course.id, idempotencyKey: courseKey(world.course.id) },
    });
    assert.equal((await settleCourseAward({ userId: historical.id, courseId: world.course.id })).status, "DUPLICATE");
    assert.equal(await world.prisma.courseQualification.count({ where: { userId: historical.id } }), 0);
  } finally {
    await world.cleanup();
  }
});

test("checkpoint qualification satisfies the course even without 95% watched, and the sign-in heal finds it", { skip: skipReason }, async () => {
  const { settleOutstandingLearningAwards } = await svc();
  const { world, published } = await checkpointWorld({ lessonRewards: [4, 6], courseReward: 10 });
  try {
    const learner = await world.newUser();
    // Qualified rows exist but the payout never ran (a crash after the correct answer).
    for (const [index, lesson] of world.lessons.entries()) {
      await world.prisma.lessonQualification.create({ data: { userId: learner.id, lessonId: lesson.id, checkpointId: published[index].checkpointId, checkpointVersion: 1 } });
      await world.prisma.lessonProgress.create({ data: { userId: learner.id, lessonId: lesson.id, isCompleted: true } });
    }
    assert.equal((await world.ledger(learner.id)).rows.length, 0);
    assert.equal(await settleOutstandingLearningAwards(learner.id), 3);
    const ledger = await world.ledger(learner.id);
    assert.deepEqual(ledger.keys, [courseKey(world.course.id), ...world.lessons.map((l) => lessonKey(l.id))].sort());
    assert.equal(ledger.spendable, 20);
    assert.equal(await settleOutstandingLearningAwards(learner.id), 0);
  } finally {
    await world.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Priorities 9 and 10: progress route and anonymous transfer on a CHECKPOINT lesson
// ---------------------------------------------------------------------------

test("self-reported completion of a CHECKPOINT lesson pays nothing, through settle, the sign-in scan and an anonymous transfer", { skip: skipReason }, async () => {
  const { settleLessonAward, settleCourseAward } = await svc();
  const { transferAnonymousState, settleOutstandingCompletionAwards } = await import("../src/lib/anonymous-transfer");
  const { world } = await checkpointWorld({ lessonRewards: [5], courseReward: 10 });
  try {
    const lessonId = world.lessons[0].id;
    const learner = await world.newUser();
    await world.complete(learner.id, lessonId);
    assert.equal((await settleLessonAward({ userId: learner.id, lessonId })).status, "NOT_ELIGIBLE");
    assert.equal((await settleCourseAward({ userId: learner.id, courseId: world.course.id })).status, "NOT_ELIGIBLE");
    assert.equal(await settleOutstandingCompletionAwards(learner.id), 0);

    // An anonymous completion made after the switch transfers as progress, with no award.
    const anon = await world.newUser();
    const session = await world.anonSession();
    await world.prisma.lessonProgress.create({ data: { sessionId: session, lessonId, isCompleted: true, completedAt: new Date(), lastPositionSeconds: 20 } });
    const result = await transferAnonymousState({ userId: anon.id, sessionId: session });
    assert.equal(result.status, "complete");
    assert.equal(result.mergedLessons, 1);
    assert.equal(result.pointsAwarded, 0);
    assert.equal(await world.prisma.lessonProgress.count({ where: { userId: anon.id, lessonId, isCompleted: true } }), 1);
    assert.equal((await world.ledger(anon.id)).rows.length, 0);
    assert.equal((await world.ledger(learner.id)).rows.length, 0);
  } finally {
    await world.cleanup();
  }
});

test("a lesson reward raised from 0 pays a qualified learner at the next heal, and the owner never earns by qualification", { skip: skipReason }, async () => {
  const { settleOutstandingLearningAwards, settleLessonAward } = await svc();
  const { world, published } = await checkpointWorld({ lessonRewards: [0], courseReward: 0 });
  try {
    const lessonId = world.lessons[0].id;
    const learner = await world.newUser();
    assert.equal((await answer(world, learner.id, lessonId, published[0].checkpointId, 1)).result, "CORRECT");
    assert.equal((await world.ledger(learner.id)).rows.length, 0);
    await world.prisma.lesson.update({ where: { id: lessonId }, data: { completionPointsReward: 3 } });
    assert.equal(await settleOutstandingLearningAwards(learner.id), 1);
    assert.equal((await world.ledger(learner.id)).spendable, 3);

    // Even a hand-made qualification for the owner never pays.
    await world.prisma.lessonQualification.create({ data: { userId: world.ownerUser.id, lessonId, checkpointId: published[0].checkpointId, checkpointVersion: 1 } });
    assert.equal((await settleLessonAward({ userId: world.ownerUser.id, lessonId })).status, "OWNER");
    assert.equal(await settleOutstandingLearningAwards(world.ownerUser.id), 0);
    assert.equal((await world.ledger(world.ownerUser.id)).rows.length, 0);
  } finally {
    await world.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Admin listing: no email, bounded
// ---------------------------------------------------------------------------

test("the admin queue lists display names, lesson and experience titles, never emails, in bounded pages", { skip: skipReason }, async () => {
  const { listLegacyRewardClaims } = await svc();
  const { world, claim } = await claimWorld();
  try {
    const extra = await world.newUser("extra", null);
    await world.complete(extra.id, world.lessons[0].id);
    const page = await listLegacyRewardClaims({ status: "PENDING_REVIEW", limit: 500 });
    const mine = page.data.filter((row) => row.lesson.id === world.lessons[0].id);
    assert.ok(page.data.length <= 50);
    assert.equal(mine.length, 1);
    assert.deepEqual(
      [mine[0].learnerDisplayName, mine[0].lesson.title, mine[0].experience.title, mine[0].status],
      ["Casey Learner", "Lesson 1", world.key, "PENDING_REVIEW"],
    );
    assert.equal(mine[0].id, claim.id);
    assert.doesNotMatch(JSON.stringify(page), /example\.test|@/);
    const paged = await listLegacyRewardClaims({ status: "PENDING_REVIEW", limit: 1 });
    assert.equal(paged.data.length, 1);
    assert.ok((await listLegacyRewardClaims({ status: "GRANTED", limit: 50 })).data.every((row) => row.status === "GRANTED"));
  } finally {
    await world.cleanup();
  }
});

test("an administrator cannot grant their own claim, and the refused grant changes nothing", { skip: skipReason }, async () => {
  const { decideLegacyRewardClaim } = await svc();
  const { world, claim, learner } = await claimWorld();
  try {
    await assert.rejects(
      decideLegacyRewardClaim({ claimId: claim.id, actorId: learner.id, decision: "GRANT" }),
      (error: unknown) => (error as { code?: string }).code === "CONFLICT",
    );
    const stored = await world.prisma.legacyRewardClaim.findUniqueOrThrow({ where: { id: claim.id } });
    assert.equal(stored.status, "PENDING_REVIEW");
    assert.equal(stored.decidedById, null, "the refused request rolled back its lock write");
    assert.equal((await world.ledger(learner.id)).rows.length, 0);
    assert.equal((await auditFor(world, claim.id)).length, 0);
  } finally {
    await world.cleanup();
  }
});

test("repeat submits after qualifying settle at most as often as attempts are allowed, and still recover an unpaid award", { skip: skipReason }, async () => {
  const { world, published } = await checkpointWorld();
  try {
    const lessonId = world.lessons[0].id;
    const checkpointId = published[0].checkpointId;
    const learner = await world.newUser();
    // A qualification whose payout never ran (for example, the process died after the answer committed).
    await world.prisma.lessonQualification.create({ data: { userId: learner.id, lessonId, checkpointId, checkpointVersion: 1 } });
    await world.complete(learner.id, lessonId);
    const key = `checkpoint-attempt:${learner.id}:${lessonId}`;
    await world.prisma.rateLimitCounter.create({ data: { key, count: 3, resetAt: new Date(Date.now() + 60_000) } });

    const limited = await answer(world, learner.id, lessonId, checkpointId, 1);
    assert.equal(limited.result, "ALREADY_QUALIFIED");
    assert.equal(limited.lesson, undefined);
    assert.equal((await world.ledger(learner.id)).rows.length, 0);

    await world.prisma.rateLimitCounter.update({ where: { key }, data: { resetAt: new Date(Date.now() - 1000) } });
    const recovered = await answer(world, learner.id, lessonId, checkpointId, 1);
    assert.equal(recovered.lesson?.status, "AWARDED");
    assert.equal((await world.ledger(learner.id)).rows.length, 2);
  } finally {
    await world.cleanup();
  }
});

test("a pending claim stays pending when qualifying pays nothing, and is closed with the payment once it does pay", { skip: skipReason }, async () => {
  const { settleLessonAward } = await svc();
  const { world, lessonId, learner, claim } = await claimWorld();
  try {
    await world.prisma.lesson.update({ where: { id: lessonId }, data: { completionPointsReward: 0 } });
    const checkpoint = (await world.prisma.lessonCheckpoint.findFirstOrThrow({ where: { lessonId, retiredAt: null } })).id;
    assert.equal((await answer(world, learner.id, lessonId, checkpoint, 1)).result, "CORRECT");
    const status = async () => (await world.prisma.legacyRewardClaim.findUniqueOrThrow({ where: { id: claim.id } })).status;
    assert.equal(await status(), "PENDING_REVIEW");
    assert.equal((await world.ledger(learner.id)).rows.filter((row) => row.idempotencyKey === lessonKey(lessonId)).length, 0);

    await world.prisma.lesson.update({ where: { id: lessonId }, data: { completionPointsReward: 5 } });
    assert.equal((await settleLessonAward({ userId: learner.id, lessonId })).status, "AWARDED");
    assert.equal(await status(), "SUPERSEDED");
  } finally {
    await world.cleanup();
  }
});

test("an answer that arrives while a replacement version is being published is not graded against the retired one", { skip: skipReason }, async () => {
  const { world, published } = await checkpointWorld();
  try {
    const lessonId = world.lessons[0].id;
    const learner = await world.newUser();
    let pending: ReturnType<typeof answer> | undefined;
    await world.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Lesson" WHERE id = ${lessonId} FOR UPDATE`;
      pending = answer(world, learner.id, lessonId, published[0].checkpointId, 1);
      await new Promise((resolve) => setTimeout(resolve, 400));
      await tx.lessonCheckpoint.updateMany({ where: { lessonId, retiredAt: null }, data: { retiredAt: new Date() } });
      await tx.lessonCheckpoint.create({
        data: { lessonId, version: 2, prompt: "Replacement?", options: ["a", "b"], answer: { create: { correctOptionIndex: 0 } } },
      });
    }, { timeout: 15_000 });
    assert.equal((await pending!).result, "CHECKPOINT_CHANGED");
    assert.equal(await world.prisma.lessonQualification.count({ where: { userId: learner.id } }), 0);
  } finally {
    await world.cleanup();
  }
});
