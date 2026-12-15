import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  createResumeGuard,
  isTrustedDuration,
  RESUME_GUARD_MAX_ATTEMPTS,
} from "@/lib/lesson-resume-guard";

function setup(opts: {
  last: number;
  completed?: boolean;
  duration: Array<number> | number; // successive getDuration() answers; the last repeats
  cuedAt?: number;
  currentTime?: () => number;
}) {
  const durations = Array.isArray(opts.duration) ? [...opts.duration] : [opts.duration];
  const offers: Array<{ seconds: number } | null> = [];
  const cues: number[] = [];
  const timers: Array<{ run: () => void; cancelled: boolean; delay: number }> = [];
  const guard = createResumeGuard({
    getSaved: () => ({ lastPositionSeconds: opts.last, isCompleted: opts.completed ?? false }),
    getDuration: () => (durations.length > 1 ? durations.shift()! : durations[0]),
    getCurrentTime: opts.currentTime,
    cuedAtSeconds: opts.cuedAt ?? opts.last,
    cueAt: (seconds) => cues.push(seconds),
    setOffer: (offer) => offers.push(offer),
    schedule: (run, delay) => {
      const timer = { run, cancelled: false, delay };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  const fireNext = () => {
    const timer = timers.find((t) => !t.cancelled && !("fired" in t));
    if (!timer) return false;
    (timer as { fired?: boolean }).fired = true;
    timer.run();
    return true;
  };
  const live = () => timers.filter((t) => !t.cancelled && !("fired" in t)).length;
  return { guard, offers, cues, timers, fireNext, live, };
}

describe("resume guard: metadata is available immediately", () => {
  test("mid-video position offers Resume at that position and does not re-cue", () => {
    const s = setup({ last: 40, duration: 100 });
    s.guard.start();
    assert.deepEqual(s.offers.at(-1), { seconds: 40 });
    assert.deepEqual(s.cues, []);
    assert.equal(s.live(), 0, "no timer left behind");
  });

  test("boundaries around the 5 second end margin on a 100 second video", () => {
    const outcome = (last: number) => {
      const s = setup({ last, duration: 100 });
      s.guard.start();
      return { offer: s.offers.at(-1), cued: s.cues.length };
    };
    assert.deepEqual(outcome(94), { offer: { seconds: 94 }, cued: 0 }, "6s from the end still resumes");
    assert.deepEqual(outcome(95), { offer: null, cued: 1 }, "exactly 5s from the end restarts");
    assert.deepEqual(outcome(96), { offer: null, cued: 1 });
    assert.deepEqual(outcome(100), { offer: null, cued: 1 });
  });

  test("a completed lesson reopens at zero with no offer and no re-cue (it was never cued late)", () => {
    const s = setup({ last: 60, completed: true, duration: 100, cuedAt: 0 });
    s.guard.start();
    assert.deepEqual(s.offers.at(-1), null);
    assert.deepEqual(s.cues, []);
  });
});

describe("resume guard: delayed or unavailable metadata", () => {
  test("a 100s video saved at 96s stays cued at zero and never offers Resume", () => {
    const s = setup({ last: 96, duration: [0, 0, 100], cuedAt: 0 });
    s.guard.start();
    assert.deepEqual(s.offers, [null]);
    s.fireNext();
    s.fireNext();
    assert.deepEqual(s.cues, []);
    assert.ok(s.offers.every((offer) => offer === null));
    assert.equal(s.live(), 0);
  });

  test("mid-video resume is offered and cued once the duration is known", () => {
    const s = setup({ last: 40, duration: [0, 100], cuedAt: 0 });
    s.guard.start();
    assert.deepEqual(s.offers, [null]);
    s.fireNext();
    assert.deepEqual(s.cues, [40]);
    assert.deepEqual(s.offers.at(-1), { seconds: 40 });
  });

  test("polling is bounded and a later player event can still resolve duration", () => {
    const s = setup({ last: 96, duration: [...Array<number>(RESUME_GUARD_MAX_ATTEMPTS + 1).fill(0), 100] });
    s.guard.start();
    let fired = 0;
    while (s.fireNext()) fired += 1;
    assert.equal(fired, RESUME_GUARD_MAX_ATTEMPTS);
    assert.equal(s.live(), 0);
    assert.deepEqual(s.offers, [null]);
    s.guard.nudge();
    assert.deepEqual(s.cues, [0]);
    assert.equal(s.guard.isDone(), true);
  });

  test("NaN and negative durations are not trusted", () => {
    for (const bad of [Number.NaN, -1, Infinity, 0, undefined, null, "100"]) assert.equal(isTrustedDuration(bad), false);
    assert.equal(isTrustedDuration(100), true);
  });

  test("a player event (nudge) re-checks immediately instead of waiting for the timer", () => {
    const s = setup({ last: 96, duration: [0, 100] });
    s.guard.start();
    s.guard.nudge();
    assert.deepEqual(s.cues, [0]);
    assert.equal(s.live(), 0, "the pending timer was cancelled");
  });
});

describe("resume guard: never overrides the viewer", () => {
  test("once the viewer started playback, a late duration changes nothing", () => {
    const s = setup({ last: 96, duration: [0, 100] });
    s.guard.start();
    s.guard.markInteracted();
    s.guard.nudge();
    assert.deepEqual(s.cues, []);
    assert.equal(s.offers.length, 1, "no further offer changes");
    assert.equal(s.live(), 0);
  });

  test("a viewer who sought away from the cue point is left where they are", () => {
    let time = 96;
    const s = setup({ last: 96, duration: [0, 100], currentTime: () => time });
    s.guard.start();
    time = 20; // sought
    s.fireNext();
    assert.deepEqual(s.cues, []);
    assert.equal(s.guard.isDone(), true);
  });

  test("player replacement or unmount cancels the pending timer and later events do nothing", () => {
    const s = setup({ last: 96, duration: [0, 100] });
    s.guard.start();
    s.guard.cancel();
    assert.equal(s.live(), 0);
    s.guard.nudge();
    s.guard.start();
    assert.deepEqual(s.cues, []);
    assert.equal(s.offers.length, 1);
  });
});
