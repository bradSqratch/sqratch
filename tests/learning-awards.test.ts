import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

const sources = walk(join(root, "src")).map((file) => ({ path: relative(root, file), code: readFileSync(file, "utf8") }));
const filesMatching = (pattern: RegExp) => sources.filter((entry) => pattern.test(entry.code)).map((entry) => entry.path).sort();

test("only the learning-awards service and points.ts call the two completion-award helpers", () => {
  assert.deepEqual(filesMatching(/\b(awardLessonCompletionPoints|awardCourseCompletionPoints)\b/), [
    "src/lib/learning-awards.ts",
    "src/lib/points.ts",
  ]);
  // The routes and the sign-in service go through the service instead.
  assert.match(read("src/app/api/progress/lesson/route.ts"), /settleLessonAward\(/);
  assert.match(read("src/app/api/progress/lesson/route.ts"), /settleCourseAward\(/);
  assert.match(read("src/lib/anonymous-transfer.ts"), /settleOutstandingLearningAwards/);
});

test("the checkpoint answer relation is read or written only by the service and the creator route", () => {
  assert.deepEqual(filesMatching(/lessonCheckpointAnswer/), []);
  // The relation is only ever selected inside the service.
  assert.deepEqual(filesMatching(/answer:\s*\{\s*(select|create)/), ["src/lib/learning-awards.ts"]);
  assert.deepEqual(filesMatching(/correctOptionIndex/).filter((path) => path.startsWith("src/app/api/")), [
    "src/app/api/creator/lessons/[lessonId]/checkpoint/route.ts",
  ]);
});

test("nothing a learner receives can carry the answer", () => {
  const learnerSurfaces = sources.filter(
    (entry) => entry.path.startsWith("src/app/api/public/") || entry.path.startsWith("src/components/experience/") || entry.path === "src/app/api/progress/lesson/route.ts",
  );
  assert.ok(learnerSurfaces.length > 5);
  for (const entry of learnerSurfaces) {
    assert.doesNotMatch(entry.code, /correctOptionIndex/, `${entry.path} references the answer`);
  }
  const route = read("src/app/api/public/experience/[experienceSlug]/lessons/[lessonId]/checkpoint/route.ts");
  assert.doesNotMatch(route, /\banswer\b\s*[:}]|include:/);
  // POST responds with the result, the retry time and a point total, nothing else.
  assert.match(route, /data: \{ result: outcome\.result, \.\.\.\(pointsAwarded > 0 \? \{ pointsAwarded \} : \{\}\) \}/);
  // No analytics event ever records an answer.
  const service = read("src/lib/learning-awards.ts");
  assert.doesNotMatch(service, /analyticsEvent|createAnalyticsEvent/);
  // The public checkpoint read selects explicit scalar columns only.
  const publicRead = service.slice(service.indexOf("export async function getPublicCheckpoint"), service.indexOf("/** What the signed-in viewer's own state"));
  assert.match(publicRead, /select: \{ id: true, version: true, prompt: true, options: true \}/);
  assert.doesNotMatch(publicRead, /answer/);
});

test("checkpoint rows are immutable: the only update retires the live version", () => {
  const writes = sources.flatMap((entry) =>
    [...entry.code.matchAll(/\b(lessonCheckpoint)\.(update|updateMany|upsert|delete|deleteMany)\(/g)].map((match) => `${entry.path}:${match[2]}`),
  );
  assert.deepEqual(writes, ["src/lib/learning-awards.ts:updateMany"]);
  const service = read("src/lib/learning-awards.ts");
  assert.match(service, /lessonCheckpoint\.updateMany\(\{ where: \{ lessonId: input\.lessonId, retiredAt: null \}, data: \{ retiredAt: new Date\(\) \} \}\)/);
  assert.deepEqual(filesMatching(/lessonCheckpointAttempt\.(update|updateMany|delete|deleteMany|upsert)\(|lessonQualification\.(update|updateMany|delete|deleteMany|upsert)\(/), []);
});

test("locks are taken before any other row: lesson first, awards after", () => {
  const service = read("src/lib/learning-awards.ts");
  const settle = service.slice(service.indexOf("export async function settleLessonAward"), service.indexOf("type CourseEvidence"));
  assert.ok(settle.indexOf("lockLessonShared(tx") < settle.indexOf("tx.lesson.findUnique"));
  assert.ok(settle.indexOf("tx.lesson.findUnique") < settle.indexOf("awardLessonCompletionPoints("));
  for (const name of ["publishCheckpoint", "switchLessonToCheckpoint"]) {
    const body = service.slice(service.indexOf(`export async function ${name}`));
    assert.ok(body.indexOf("lockLessonExclusive(tx") > 0);
    assert.ok(body.indexOf("lockLessonExclusive(tx") < body.indexOf("tx.lesson"), `${name} locks before reading`);
  }
  // The claim row is locked before the ledger is touched.
  const decide = service.slice(service.indexOf("async function decideInTransaction"));
  assert.ok(decide.indexOf("legacyRewardClaim.updateMany") < decide.indexOf("awardLessonCompletionPoints("));
  // No rate-limit fallback: the attempt counter is its own atomic statements, not the env-gated shared limiter.
  assert.doesNotMatch(service, /sharedRateLimit|rate-limit-shared/);
  assert.match(service, /checkpoint-attempt:\$\{userId\}:\$\{lessonId\}/);
});

test("the claim decision writes its audit row inside the decision transaction", () => {
  const service = read("src/lib/learning-awards.ts");
  const decide = service.slice(service.indexOf("async function decideInTransaction"), service.indexOf("export async function decideLegacyRewardClaim"));
  assert.match(decide, /recordAdminAudit\(tx,/);
  for (const action of ["legacy_reward_claim.grant", "legacy_reward_claim.decline", "legacy_reward_claim.supersede"]) {
    assert.match(decide, new RegExp(action.replace(".", "\\.")));
  }
  assert.match(service, /db\.\$transaction\(\(tx\) => decideInTransaction\(tx, input, reason\)\)/);
});

test("route guards: creator routes need a creator, admin routes need an admin, learners sign in to answer", () => {
  const guards: Array<[string, RegExp, RegExp]> = [
    ["src/app/api/creator/lessons/[lessonId]/checkpoint/route.ts", /getCreatorContext\(\)/, /ownerUserId: creator\.userId/],
    ["src/app/api/creator/lessons/[lessonId]/checkpoint/switch/route.ts", /getCreatorContext\(\)/, /ownerUserId: creator\.userId/],
    ["src/app/api/admin/legacy-reward-claims/route.ts", /getAdminContext\(\)/, /listLegacyRewardClaims\(/],
    ["src/app/api/admin/legacy-reward-claims/[id]/route.ts", /getAdminContext\(\)/, /actorId: admin\.userId/],
  ];
  for (const [path, guard, bound] of guards) {
    const code = read(path);
    assert.match(code, guard, path);
    assert.match(code, bound, path);
    assert.ok(code.search(guard) < code.search(/\b(get|publish|switch|decide|list)\w*(Checkpoint|Claim|Claims|Lesson\w*)\(/), `${path} authorizes before calling the service`);
  }
  const learner = read("src/app/api/public/experience/[experienceSlug]/lessons/[lessonId]/checkpoint/route.ts");
  assert.match(learner, /status: 401/);
  assert.match(learner, /status: 429/);
  assert.match(learner, /isOwner: access\.isCreatorOwner/);
  // Identity is the session's, never the body's.
  assert.doesNotMatch(learner, /body\??\.(userId|lessonId|isOwner)/);
});

test("the progress route skips rewards for CHECKPOINT lessons but still saves progress and analytics", () => {
  const route = read("src/app/api/progress/lesson/route.ts");
  // Watching a checkpoint lesson saves the position but never marks it completed.
  assert.match(route, /isCompleted: isCompleted && currentLesson\.participationPolicy === "LEGACY_SELF_REPORTED"/);
  const guarded = route.slice(route.indexOf('saved.policy === "LEGACY_SELF_REPORTED"'), route.indexOf("const normalizedEventName"));
  assert.match(guarded, /await settleLessonAward/);
  assert.doesNotMatch(guarded, /raiseLessonProgress|createAnalyticsEvent/);
  assert.ok(route.indexOf("await lockLessonShared(") < route.indexOf("const currentLesson"));
  assert.ok(route.indexOf("await raiseLessonProgress(") < route.indexOf('saved.policy === "LEGACY_SELF_REPORTED"'));
  assert.match(route, /createAnalyticsEvent\(/);
});

test("the lesson PATCH never writes the policy and the lesson routes expose it", () => {
  const route = read("src/app/api/creator/lessons/route.ts");
  assert.doesNotMatch(route, /participationPolicy:\s*(["']|body)/);
  assert.match(route, /A lesson cannot be moved back to self-reported completion\./);
  assert.match(route, /participationPolicy: lesson\.participationPolicy/);
  const lesson = read("src/app/api/public/experience/[experienceSlug]/lessons/[lessonId]/route.ts");
  assert.match(lesson, /participationPolicy: lesson\.participationPolicy/);
  assert.match(lesson, /claimStatus,/);
  // Nothing in code or migration changes an existing lesson's policy at deploy time.
  const migration = read("prisma/migrations/20261120130000_add_lesson_qualification/migration.sql");
  assert.doesNotMatch(migration.replace(/ON (UPDATE|DELETE) CASCADE/g, ""), /\bUPDATE\b|\bINSERT\b|\bDELETE\b|\bDROP\b|\bTRUNCATE\b/);
  const alters = migration.split("\n").filter((line) => line.startsWith("ALTER TABLE"));
  assert.ok(alters.every((line) => line.startsWith('ALTER TABLE "Lesson" ADD COLUMN') || line.includes("ADD CONSTRAINT") && line.includes("FOREIGN KEY")));
  assert.match(migration, /ADD COLUMN\s+"participationPolicy" "LessonParticipationPolicy" NOT NULL DEFAULT 'LEGACY_SELF_REPORTED'/);
  assert.deepEqual(
    sources.filter((e) => /participationPolicy:\s*"CHECKPOINT"/.test(e.code)).map((e) => e.path),
    ["src/lib/learning-awards.ts"],
  );
});

test("checkpoint input validation", async () => {
  const { validateCheckpointInput, LearningAwardError } = await import("../src/lib/learning-awards");
  const ok = validateCheckpointInput({ prompt: "  What?  ", options: [" a ", "b"], correctOptionIndex: 1 });
  assert.deepEqual(ok, { prompt: "What?", options: ["a", "b"], correctOptionIndex: 1 });
  const invalid = [
    { prompt: "", options: ["a", "b"], correctOptionIndex: 0 },
    { prompt: "x".repeat(501), options: ["a", "b"], correctOptionIndex: 0 },
    { prompt: "q", options: "ab", correctOptionIndex: 0 },
    { prompt: "q", options: ["a"], correctOptionIndex: 0 },
    { prompt: "q", options: Array.from({ length: 7 }, (_, i) => `o${i}`), correctOptionIndex: 0 },
    { prompt: "q", options: ["a", 2], correctOptionIndex: 0 },
    { prompt: "q", options: ["a", "A"], correctOptionIndex: 0 },
    { prompt: "q", options: ["a", "b"], correctOptionIndex: -1 },
    { prompt: "q", options: ["a", "b"], correctOptionIndex: "1" },
    { prompt: "q", options: ["a", "x".repeat(201)], correctOptionIndex: 0 },
  ];
  for (const input of invalid) {
    assert.throws(() => validateCheckpointInput(input), (error: unknown) => error instanceof LearningAwardError && error.code === "INVALID_INPUT");
  }
});

test("the attempt limit constants match the documented policy", async () => {
  const { CHECKPOINT_ATTEMPT_LIMIT, CHECKPOINT_ATTEMPT_WINDOW_MS } = await import("../src/lib/learning-awards");
  assert.equal(CHECKPOINT_ATTEMPT_LIMIT, 3);
  assert.equal(CHECKPOINT_ATTEMPT_WINDOW_MS, 10 * 60 * 1000);
});
