import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  COMPLETION_THRESHOLD,
  PROGRESS_INTERVAL_MS,
  createPlaybackTracker,
  formatPlaybackTime,
  mergePlaybackProgress,
  resolveResumeStart,
  type TrackerSave,
} from "@/lib/lesson-playback-tracker";

function setup() {
  const saves: TrackerSave[] = [];
  let clock = 1_000_000;
  const tracker = createPlaybackTracker({ enqueue: (s) => saves.push(s), now: () => clock });
  return { tracker, saves, advance: (ms: number) => void (clock += ms) };
}
const kinds = (saves: TrackerSave[]) => saves.map((s) => s.kind);
const DURATION = 1800; // 30 minutes

function setupPlaying() {
  const h = setup();
  h.tracker.playing(0, DURATION);
  assert.deepEqual(kinds(h.saves.splice(0)), ["started"]);
  return h;
}

describe("playback tracker", () => {
  test("the completion threshold stays at 95%", () => {
    assert.equal(COMPLETION_THRESHOLD, 0.95);
  });

  test("a start is requested only when the viewer plays, and only once", () => {
    const { tracker, saves } = setup();
    assert.equal(saves.length, 0, "a ready or cued player emits nothing");
    tracker.playing(44, DURATION);
    tracker.playing(50, DURATION);
    assert.deepEqual(kinds(saves), ["started"]);
    assert.equal(saves[0].seconds, 44);
  });

  test("ticks inside the interval are throttled; forced ticks (pause) are not", () => {
    const { tracker, saves, advance } = setupPlaying();
    tracker.tick(10, DURATION);
    advance(5000);
    tracker.tick(15, DURATION);
    assert.equal(saves.length, 1);
    tracker.tick(16, DURATION, true);
    assert.equal(saves.length, 2);
    advance(PROGRESS_INTERVAL_MS);
    tracker.tick(40, DURATION);
    assert.equal(saves.length, 3);
  });

  test("reaching 95% requests exactly one completion, however many ticks follow", () => {
    const { tracker, saves, advance } = setupPlaying();
    tracker.tick(1710, DURATION); // 95%
    advance(PROGRESS_INTERVAL_MS);
    tracker.tick(1720, DURATION);
    advance(PROGRESS_INTERVAL_MS);
    tracker.tick(1740, DURATION);
    assert.deepEqual(kinds(saves), ["completed", "progress", "progress"]);
    assert.equal(saves.filter((s) => s.isCompleted).length, 1);
  });

  test("pre-play time updates, pause and end do not save or grant completion", () => {
    const { tracker, saves } = setup();
    tracker.tick(96, 100);
    tracker.tick(96, 100, true);
    tracker.ended(100);
    assert.deepEqual(saves, []);
  });

  test("crossing 95% is immediate even within the ordinary save interval", () => {
    const { tracker, saves } = setupPlaying();
    tracker.tick(90, 100);
    tracker.tick(96, 100);
    assert.deepEqual(kinds(saves), ["progress", "completed"]);
  });

  test("below the threshold only progress is saved", () => {
    const { tracker, saves } = setupPlaying();
    tracker.tick(1709, DURATION);
    assert.deepEqual(kinds(saves), ["progress"]);
    assert.equal(saves[0].isCompleted, false);
  });

  test("after a confirmed completion, a pause at 29:45 and the end keep saving the playhead", () => {
    const { tracker, saves } = setupPlaying();
    tracker.tick(1710, DURATION); // completion at 28:30
    tracker.confirmed();
    tracker.tick(1785, DURATION, true); // pause at 29:45
    tracker.ended(DURATION); // end at 30:00
    assert.deepEqual(kinds(saves), ["completed", "progress", "progress"]);
    assert.equal(saves[1].seconds, 1785);
    assert.equal(saves[2].seconds, DURATION);
    assert.ok(saves.slice(1).every((s) => s.isCompleted === false), "never a second completion");
  });

  test("an already-credited lesson never requests a completion on replay", () => {
    const { tracker, saves } = setupPlaying();
    tracker.confirmed(); // progress loaded as completed
    tracker.tick(1750, DURATION, true);
    tracker.ended(DURATION);
    assert.deepEqual(kinds(saves), ["progress", "progress"]);
  });

  test("a completion still in flight is not requested again at the end", () => {
    const { tracker, saves } = setupPlaying();
    tracker.tick(1710, DURATION);
    tracker.ended(DURATION);
    assert.equal(saves.filter((s) => s.kind === "completed").length, 1);
    assert.equal(saves[1].kind, "progress");
  });

  test("a finish without a prior tick requests the completion at the full duration", () => {
    const { tracker, saves } = setupPlaying();
    tracker.ended(DURATION);
    assert.deepEqual(kinds(saves), ["completed"]);
    assert.equal(saves[0].seconds, DURATION);
  });

  test("after a give-up the next tick may ask again; a retry marks it outstanding", () => {
    const { tracker, saves, advance } = setupPlaying();
    tracker.tick(1720, DURATION);
    tracker.completionFailed();
    advance(PROGRESS_INTERVAL_MS);
    tracker.tick(1730, DURATION);
    assert.equal(saves.filter((s) => s.kind === "completed").length, 2);
    tracker.completionFailed();
    tracker.retrying();
    tracker.ended(DURATION);
    assert.equal(saves.filter((s) => s.kind === "completed").length, 2, "retrying() blocks a duplicate request");
  });

  test("reset clears everything for the next lesson", () => {
    const { tracker, saves } = setup();
    tracker.playing(0, DURATION);
    tracker.ended(DURATION);
    tracker.confirmed();
    tracker.reset();
    tracker.playing(0, DURATION);
    tracker.ended(DURATION);
    assert.deepEqual(kinds(saves), ["started", "completed", "started", "completed"]);
  });

  test("zero or unknown duration never reads as 95%", () => {
    const { tracker, saves } = setupPlaying();
    tracker.tick(100, 0);
    tracker.tick(100, Number.NaN, true);
    assert.deepEqual(kinds(saves), ["progress", "progress"]);
  });
});

describe("resume position", () => {
  test("a partly watched lesson cues at the saved second and offers resume / start over", () => {
    assert.deepEqual(resolveResumeStart({ lastPositionSeconds: 44.9, isCompleted: false }), { startSeconds: 44, offer: true });
  });
  test("no saved position, or a completed lesson, starts from the beginning with no offer", () => {
    assert.deepEqual(resolveResumeStart({ lastPositionSeconds: 0, isCompleted: false }), { startSeconds: 0, offer: false });
    assert.deepEqual(resolveResumeStart({ lastPositionSeconds: null, isCompleted: false }), { startSeconds: 0, offer: false });
    assert.deepEqual(resolveResumeStart({ lastPositionSeconds: 1750, isCompleted: true }), { startSeconds: 0, offer: false });
  });
  test("a position within five seconds of the end restarts once the duration is known", () => {
    assert.deepEqual(resolveResumeStart({ lastPositionSeconds: 1796, isCompleted: false, durationSeconds: 1800 }), { startSeconds: 0, offer: false });
    assert.deepEqual(resolveResumeStart({ lastPositionSeconds: 1794, isCompleted: false, durationSeconds: 1800 }), { startSeconds: 1794, offer: true });
  });
  test("garbage positions fall back to the beginning", () => {
    assert.deepEqual(resolveResumeStart({ lastPositionSeconds: Number.NaN, isCompleted: false }), { startSeconds: 0, offer: false });
    assert.deepEqual(resolveResumeStart({ lastPositionSeconds: -5, isCompleted: false }), { startSeconds: 0, offer: false });
  });
  test("playback time formats as m:ss and h:mm:ss", () => {
    assert.equal(formatPlaybackTime(44), "0:44");
    assert.equal(formatPlaybackTime(754), "12:34");
    assert.equal(formatPlaybackTime(3725), "1:02:05");
  });
});


test("a late start response cannot undo a newer completion on the same lesson", () => {
  const latest = { lessonId: "lesson", lastPositionSeconds: 96, isCompleted: true, updatedAt: "2026-12-14T18:00:00Z" };
  const late = { lessonId: "lesson", lastPositionSeconds: 0, isCompleted: false, updatedAt: "2026-12-14T17:59:59Z" };
  assert.deepEqual(mergePlaybackProgress(latest, late), latest);
  const otherLesson = { ...late, lessonId: "other" };
  assert.deepEqual(mergePlaybackProgress(latest, otherLesson), otherLesson);
});
