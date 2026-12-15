import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { raiseLessonProgress, resolveLessonEventName } from "@/lib/lesson-progress";

type Counts = { created: number; flipped: number };
const row = { lessonId: "l", lastPositionSeconds: 100, isCompleted: true, completedAt: new Date(), updatedAt: new Date() };
function fakeDb(counts: Counts, owner: "user" | "anon" = "user") {
  const db = {
    lessonProgress: {
      createMany: async () => ({ count: counts.created }),
      updateMany: async (args: { where: { isCompleted?: boolean } }) => ({ count: args.where.isCompleted === false ? counts.flipped : 0 }),
      findFirst: async () => row,
    },
  };
  void owner;
  return db as unknown as Parameters<typeof raiseLessonProgress>[0];
}
const save = (db: ReturnType<typeof fakeDb>, isCompleted = true) =>
  raiseLessonProgress(db, { userId: "u" }, { lessonId: "l", lastPositionSeconds: 100, isCompleted });

describe("completedNow marks only the write that created the completion", () => {
  test("the first write for an owner and lesson, already completed (seek to the end, lost start), counts", async () => {
    assert.equal((await save(fakeDb({ created: 1, flipped: 0 }))).completedNow, true);
  });
  test("the write that flips an in-progress row to complete counts", async () => {
    assert.equal((await save(fakeDb({ created: 0, flipped: 1 }))).completedNow, true);
  });
  test("a replay or a later tick on an already complete row does not", async () => {
    assert.equal((await save(fakeDb({ created: 0, flipped: 0 }))).completedNow, false);
  });
  test("a plain progress save never counts, even when the row is already complete", async () => {
    assert.equal((await save(fakeDb({ created: 1, flipped: 1 }), false)).completedNow, false);
  });
});

describe("resolveLessonEventName", () => {
  const base = { credited: true, completedNow: false, alreadyRecorded: false };
  test("started and progress events are untouched", () => {
    assert.equal(resolveLessonEventName({ ...base, requested: "lesson_started" }), "lesson_started");
    assert.equal(resolveLessonEventName({ ...base, requested: "lesson_progress" }), "lesson_progress");
  });
  test("a credited lesson records one completion: the write that created it", () => {
    assert.equal(resolveLessonEventName({ ...base, requested: "lesson_completed", completedNow: true }), "lesson_completed");
  });
  test("a replay, retry or later tick on a credited lesson is recorded as progress", () => {
    assert.equal(resolveLessonEventName({ ...base, requested: "lesson_completed" }), "lesson_progress");
  });
  test("a checkpoint lesson's video end is recorded once per learner, whatever completedNow says", () => {
    const checkpoint = { credited: false, completedNow: false };
    assert.equal(resolveLessonEventName({ ...checkpoint, requested: "lesson_completed", alreadyRecorded: false }), "lesson_completed");
    assert.equal(resolveLessonEventName({ ...checkpoint, requested: "lesson_completed", alreadyRecorded: true }), "lesson_progress");
  });
});

describe("progress route: persistence, credit and events stay separate", () => {
  const route = readFileSync("src/app/api/progress/lesson/route.ts", "utf8");

  test("rewards are still gated on persisted completion of a self-reported lesson", () => {
    assert.match(route, /progress\.isCompleted &&\s*!access\.isCreatorOwner &&\s*saved\.policy === "LEGACY_SELF_REPORTED"/);
    assert.match(route, /isCompleted: isCompleted && currentLesson\.participationPolicy === "LEGACY_SELF_REPORTED"/);
  });
  test("the event name comes from the once-only resolver and flags whether this request created the credit", () => {
    assert.match(route, /name: recordedName/);
    assert.match(route, /credited: credited && completedNow/);
    assert.doesNotMatch(route, /name: normalizedEventName/);
  });
  test("a failed analytics write cannot undo or hide a stored save", () => {
    const eventBlock = route.slice(route.indexOf("await createAnalyticsEvent"));
    assert.match(eventBlock, /try \{[\s\S]*await recordEvent\(prisma\);[\s\S]*catch \(analyticsError\)/);
    assert.ok(eventBlock.indexOf("catch (analyticsError)") < eventBlock.indexOf("NextResponse.json"));
  });
  test("checkpoint video ends are serialized and scoped to their own analytics viewer", () => {
    assert.match(route, /userId \? \{ userId \} : \{ sessionId, userId: null \}/);
    assert.match(route, /await lockPlaybackAnalytics\(tx,[\s\S]*await recordEvent\(tx\)/);
  });
});

describe("player wiring: completion is requested once and confirmed before it counts as sent", () => {
  const player = readFileSync("src/components/experience/lesson-client.tsx", "utf8");

  test("both players report through the shared tracker, never straight to the queue", () => {
    assert.equal((player.match(/tracker\.ended\(/g) ?? []).length, 2, "YouTube end and uploaded-video end");
    assert.ok((player.match(/tracker\.tick\(/g) ?? []).length >= 4);
    assert.equal((player.match(/"lesson_completed"/g) ?? []).length, 0, "only the tracker names a completion");
  });
  test("a completion counts as sent only from the server-confirmed save event", () => {
    const confirmations = player.match(/tracker\.confirmed\(\)/g) ?? [];
    assert.equal(
      confirmations.length,
      3,
      "on a confirmed save, when progress already says completed, and when the server accepted the checkpoint answer",
    );
    assert.match(player, /onCheckpointQualified = useCallback\(\(\) => \{[\s\S]{0,120}tracker\.confirmed\(\)/);
  });
  test("a give-up lets the completion be asked for again and tells the viewer", () => {
    assert.match(player, /event\.type === "gave-up"[\s\S]{0,260}tracker\.completionFailed\(\)[\s\S]{0,120}setSaveFailure/);
  });
  test("results for another lesson never touch this lesson's state", () => {
    assert.match(player, /event\.item\.lessonId !== lessonIdRef\.current/);
  });
  test("saves are queued rather than dropped, and the completion survives navigation", () => {
    assert.doesNotMatch(player, /submittingRef/);
    assert.match(player, /keepalive: item\.kind === "completed"/);
  });
  test("the page asks the queue to resume when it becomes visible again", () => {
    assert.match(player, /lessonSaver\.resume\(\)/);
  });
});

describe("positions saved after the lesson was credited (10c)", () => {
  test("a later progress save on a credited lesson records progress, never a second completion", () => {
    for (const credited of [true, false]) {
      assert.equal(
        resolveLessonEventName({
          requested: "lesson_progress",
          credited,
          completedNow: false,
          alreadyRecorded: true,
        }),
        "lesson_progress",
      );
    }
  });
  test("progress saves send isCompleted false, so they cannot change credit", async () => {
    // raiseLessonProgress is raise-only: a lower or equal position with isCompleted false is a no-op.
    const { createPlaybackTracker } = await import("@/lib/lesson-playback-tracker");
    const sent: Array<{ isCompleted: boolean; kind: string }> = [];
    const tracker = createPlaybackTracker({ enqueue: (s) => sent.push(s), now: () => 0 });
    tracker.confirmed();
    tracker.tick(1785, 1800, true);
    tracker.ended(1800);
    assert.ok(sent.every((s) => s.kind === "progress" && s.isCompleted === false));
  });
});
