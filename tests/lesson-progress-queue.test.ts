import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  createLessonProgressSaver,
  isRetryableSaveError,
  type LessonSaveItem,
} from "@/lib/lesson-progress-queue";

const item = (over: Partial<LessonSaveItem> = {}): LessonSaveItem => ({
  lessonId: "L1",
  kind: "progress",
  seconds: 10,
  eventName: "lesson_progress",
  isCompleted: false,
  ...over,
});
const completed = (lessonId = "L1"): LessonSaveItem =>
  item({ lessonId, kind: "completed", eventName: "lesson_completed", isCompleted: true, seconds: 100 });

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A controllable server: each send() waits for the test to settle it. */
function harness(opts: { backoffMs?: number[] } = {}) {
  const sent: LessonSaveItem[] = [];
  const settlers: Array<{ ok: (value?: unknown) => void; fail: (error: unknown) => void }> = [];
  const timers: Array<{ run: () => void; delay: number }> = [];
  const saved: LessonSaveItem[] = [];
  const gaveUp: LessonSaveItem[] = [];
  const saver = createLessonProgressSaver<unknown>({
    send: (next) =>
      new Promise((resolve, reject) => {
        sent.push(next);
        settlers.push({ ok: resolve, fail: reject });
      }),
    isRetryable: isRetryableSaveError,
    schedule: (run, delay) => timers.push({ run, delay }),
    onSaved: (done) => saved.push(done),
    onGiveUp: (failed) => gaveUp.push(failed),
    backoffMs: opts.backoffMs,
  });
  const settle = async (index: number, how: "ok" | Error | { status: number | null }) => {
    if (how === "ok") settlers[index].ok({});
    else settlers[index].fail(how);
    await tick();
  };
  return { saver, sent, saved, gaveUp, timers, settle };
}

describe("lesson progress save queue", () => {
  test("a completion requested while a save is in flight is queued, not dropped", async () => {
    const h = harness();
    h.saver.enqueue(item());
    h.saver.enqueue(completed());
    assert.equal(h.sent.length, 1, "one request at a time");
    await h.settle(0, "ok");
    assert.deepEqual(h.sent.map((s) => s.kind), ["progress", "completed"]);
    await h.settle(1, "ok");
    assert.deepEqual(h.saved.map((s) => s.kind), ["progress", "completed"]);
  });

  test("a pending completion is sent before queued progress", async () => {
    const h = harness();
    h.saver.enqueue(item({ seconds: 1 }));
    h.saver.enqueue(item({ lessonId: "L2", seconds: 2 }));
    h.saver.enqueue(completed());
    await h.settle(0, "ok");
    assert.equal(h.sent[1].kind, "completed");
  });

  test("ordinary progress updates coalesce to the latest position per lesson", async () => {
    const h = harness();
    h.saver.enqueue(item({ seconds: 1 }));
    h.saver.enqueue(item({ seconds: 2 }));
    h.saver.enqueue(item({ seconds: 3 }));
    h.saver.enqueue(item({ seconds: 4 }));
    await h.settle(0, "ok");
    assert.deepEqual(h.sent.map((s) => s.seconds), [1, 4]);
  });

  test("the same completion cannot be queued twice while it is pending, in flight or retrying", async () => {
    const h = harness();
    assert.equal(h.saver.enqueue(completed()), true);
    assert.equal(h.saver.enqueue(completed()), false, "in flight");
    await h.settle(0, new Error("network") as never);
    assert.equal(h.saver.enqueue(completed()), false, "waiting to retry");
    assert.equal(h.timers.length, 1);
    h.timers[0].run();
    await tick();
    assert.equal(h.saver.enqueue(completed()), false, "retry in flight");
    await h.settle(1, "ok");
    assert.equal(h.saved.length, 1);
    assert.equal(h.saver.enqueue(completed()), true, "only a new request after success is accepted");
  });

  test("a transient failure is retried with growing delays and only then reported saved", async () => {
    const h = harness();
    h.saver.enqueue(completed());
    await h.settle(0, { status: 503 });
    assert.equal(h.saved.length, 0, "not saved yet");
    assert.equal(h.timers[0].delay, 1000);
    h.timers[0].run();
    await tick();
    await h.settle(1, { status: null });
    assert.equal(h.timers[1].delay, 2000);
    h.timers[1].run();
    await tick();
    await h.settle(2, "ok");
    assert.deepEqual(h.saved.map((s) => s.kind), ["completed"]);
    assert.equal(h.gaveUp.length, 0);
  });

  test("retries are bounded and the give-up is reported so the caller can ask again later", async () => {
    const h = harness();
    h.saver.enqueue(completed());
    for (let attempt = 0; attempt < 4; attempt++) {
      await h.settle(attempt, { status: 500 });
      if (h.timers[attempt]) {
        h.timers[attempt].run();
        await tick();
      }
    }
    assert.equal(h.sent.length, 4, "one try plus three retries");
    assert.equal(h.gaveUp.length, 1);
    assert.equal(h.saved.length, 0);
    assert.equal(h.saver.enqueue(completed()), true, "after giving up a new request is accepted");
  });

  test("a definite rejection (4xx) is never retried, but 408 and 429 are", async () => {
    const rejected = harness();
    rejected.saver.enqueue(completed());
    await rejected.settle(0, { status: 403 });
    assert.equal(rejected.timers.length, 0);
    assert.equal(rejected.gaveUp.length, 1);

    for (const status of [408, 429]) {
      const transient = harness();
      transient.saver.enqueue(completed());
      await transient.settle(0, { status });
      assert.equal(transient.timers.length, 1, `status ${status} is retried`);
    }
  });

  test("ordinary progress is not retried (the next tick replaces it)", async () => {
    const h = harness();
    h.saver.enqueue(item());
    await h.settle(0, { status: 500 });
    assert.equal(h.timers.length, 0);
    assert.equal(h.gaveUp.length, 1);
  });

  test("a failed save never blocks the queue behind it", async () => {
    const h = harness();
    h.saver.enqueue(item({ seconds: 1 }));
    h.saver.enqueue(completed());
    await h.settle(0, { status: 500 });
    assert.equal(h.sent[1].kind, "completed", "the completion proceeds after the failed progress");
  });

  test("a completion for a lesson the viewer left is still delivered and tagged with its own lesson", async () => {
    const h = harness();
    h.saver.enqueue(item({ lessonId: "L1" }));
    h.saver.enqueue(completed("L1"));
    h.saver.enqueue(item({ lessonId: "L2", seconds: 5 }));
    await h.settle(0, "ok");
    await h.settle(1, "ok");
    await h.settle(2, "ok");
    assert.deepEqual(h.saved.map((s) => `${s.kind}:${s.lessonId}`), ["progress:L1", "completed:L1", "progress:L2"]);
  });

  test("two lessons can each have one completion", async () => {
    const h = harness();
    assert.equal(h.saver.enqueue(completed("L1")), true);
    assert.equal(h.saver.enqueue(completed("L2")), true);
  });
});

describe("isRetryableSaveError", () => {
  test("classifies network, server and rate-limit failures as transient", () => {
    assert.equal(isRetryableSaveError({ status: null }), true);
    assert.equal(isRetryableSaveError(new Error("boom")), true);
    assert.equal(isRetryableSaveError({ status: 500 }), true);
    assert.equal(isRetryableSaveError({ status: 429 }), true);
    assert.equal(isRetryableSaveError({ status: 408 }), true);
    assert.equal(isRetryableSaveError({ status: 200 }), true, "an ok response whose body could not be read");
    assert.equal(isRetryableSaveError({ status: 401 }), false);
    assert.equal(isRetryableSaveError({ status: 404 }), false);
  });
});

describe("leaving the page", () => {
  test("flush sends a completion queued behind an in-flight save, so closing the tab cannot lose it", async () => {
    const h = harness();
    h.saver.enqueue(item());
    h.saver.enqueue(completed());
    assert.equal(h.sent.length, 1);
    h.saver.flush();
    assert.deepEqual(h.sent.map((s) => s.kind), ["progress", "completed"]);
    await h.settle(1, "ok");
    assert.deepEqual(h.saved.map((s) => s.kind), ["completed"]);
    assert.equal(h.saver.enqueue(completed()), true, "confirmed, so it can be requested again");
  });

  test("flush sends a completion that is waiting to retry, and the later timer does nothing", async () => {
    const h = harness();
    h.saver.enqueue(completed());
    await h.settle(0, { status: 503 });
    assert.equal(h.saver.snapshot().waiting, 1);
    h.saver.flush();
    assert.equal(h.sent.length, 2);
    await h.settle(1, "ok");
    h.timers[0].run();
    await tick();
    assert.equal(h.sent.length, 2, "no duplicate request when the retry timer fires");
    assert.equal(h.saved.length, 1);
  });

  test("flush leaves ordinary progress alone", async () => {
    const h = harness();
    h.saver.enqueue(item({ seconds: 1 }));
    h.saver.enqueue(item({ seconds: 2 }));
    h.saver.flush();
    assert.equal(h.sent.length, 1);
  });
});

// ---------------------------------------------------------------------------------------------
// Hide / return, timeouts and manual retry
// ---------------------------------------------------------------------------------------------

type Timer = { run: () => void; delay: number; kind: "retry" | "timeout" };

function harness2(
  opts: { timeoutMs?: number; viewer?: { key: string | undefined }; backoffMs?: number[] } = {},
) {
  const sent: LessonSaveItem[] = [];
  const signals: Array<AbortSignal | undefined> = [];
  const settlers: Array<{ ok: (value?: unknown) => void; fail: (error: unknown) => void }> = [];
  const timers: Timer[] = [];
  const saved: LessonSaveItem[] = [];
  const gaveUp: Array<{ item: LessonSaveItem; error: unknown }> = [];
  const saver = createLessonProgressSaver<unknown>({
    send: (next, signal) =>
      new Promise((resolve, reject) => {
        sent.push(next);
        signals.push(signal);
        settlers.push({ ok: resolve, fail: reject });
      }),
    isRetryable: isRetryableSaveError,
    schedule: (run, delay) => timers.push({ run, delay, kind: "retry" }),
    setTimer: (run, delay) => timers.push({ run, delay, kind: "timeout" }),
    timeoutMs: opts.timeoutMs,
    getViewerKey: opts.viewer ? () => opts.viewer!.key : undefined,
    onSaved: (done) => saved.push(done),
    onGiveUp: (item, error) => gaveUp.push({ item, error }),
    backoffMs: opts.backoffMs,
  });
  const settle = async (index: number, how: "ok" | Error | { status: number | null }) => {
    if (how === "ok") settlers[index].ok({});
    else settlers[index].fail(how);
    await tick();
  };
  const fireTimer = async (index: number) => {
    timers[index].run();
    await tick();
  };
  return { saver, sent, signals, saved, gaveUp, timers, settle, fireTimer };
}
const http = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

describe("completion survives a hide, a timeout and a lost response", () => {
  test("hide while a completion is queued behind a save: a 503 defers it instead of giving up, and return re-sends it", async () => {
    const h = harness2();
    h.saver.enqueue(item()); // ordinary save in flight
    h.saver.enqueue(completed()); // queued behind it
    h.saver.flush(); // page hidden
    assert.deepEqual(h.sent.map((s) => s.kind), ["progress", "completed"], "the completion is sent right away");
    await h.settle(1, http(503));
    assert.equal(h.gaveUp.length, 0, "a temporary hide is not a give-up");
    assert.equal(h.saver.snapshot().deferred, 1);
    assert.equal(h.saver.snapshot().reserved, 1, "still owed, still reserved");

    await h.settle(0, "ok"); // the ordinary save finishes
    h.saver.resume(); // page visible again
    await tick();
    assert.equal(h.sent.at(-1)?.kind, "completed");
    await h.settle(2, "ok");
    assert.deepEqual(h.saved.filter((s) => s.kind === "completed").length, 1);
    assert.equal(h.gaveUp.length, 0);
  });

  test("flush is idempotent: hide followed by pagehide does not send the completion twice", async () => {
    const h = harness2();
    h.saver.enqueue(item());
    h.saver.enqueue(completed());
    h.saver.flush();
    h.saver.flush();
    assert.equal(h.sent.filter((s) => s.kind === "completed").length, 1);
  });

  test("a retry waiting out its delay is sent at once on return (background timers are throttled), and the stale timer does nothing", async () => {
    const h = harness2();
    h.saver.enqueue(completed());
    await h.settle(0, http(503));
    assert.equal(h.saver.snapshot().waiting, 1);
    h.saver.resume();
    await tick();
    assert.equal(h.sent.length, 2, "re-sent immediately");
    await h.fireTimer(h.timers.findIndex((t) => t.kind === "retry"));
    assert.equal(h.sent.length, 2, "the old timer must not send a third copy");
    await h.settle(1, "ok");
    assert.equal(h.saved.length, 1);
  });

  test("a request that never settles times out, is aborted, and does not block later saves", async () => {
    const h = harness2({ timeoutMs: 15000 });
    h.saver.enqueue(item({ seconds: 1 }));
    h.saver.enqueue(completed());
    assert.equal(h.sent.length, 1);
    const timeoutIndex = h.timers.findIndex((t) => t.kind === "timeout");
    assert.equal(h.timers[timeoutIndex].delay, 15000);
    await h.fireTimer(timeoutIndex);
    assert.equal(h.signals[0]?.aborted, true, "the hung request is aborted");
    assert.equal(h.sent.length, 2, "the next save proceeds");
    assert.equal(h.sent[1].kind, "completed");
    await h.settle(1, "ok");
    assert.equal(h.saved.filter((s) => s.kind === "completed").length, 1);
  });

  test("a timed-out completion is retried", async () => {
    const h = harness2({ timeoutMs: 15000 });
    h.saver.enqueue(completed());
    await h.fireTimer(h.timers.findIndex((t) => t.kind === "timeout"));
    assert.equal(h.saver.snapshot().waiting, 1, "timeout is a transient failure");
    await h.fireTimer(h.timers.findIndex((t) => t.kind === "retry"));
    assert.equal(h.sent.length, 2);
    await h.settle(1, "ok");
    assert.equal(h.saved.length, 1);
    assert.equal(h.gaveUp.length, 0);
  });

  test("a delayed reply that arrives after the timeout is honoured once, and the retry that overtook it adds nothing", async () => {
    const h = harness2({ timeoutMs: 15000 });
    h.saver.enqueue(completed());
    await h.fireTimer(h.timers.findIndex((t) => t.kind === "timeout"));
    await h.fireTimer(h.timers.findIndex((t) => t.kind === "retry")); // retry now in flight
    await h.settle(0, "ok"); // the first request finally answers
    assert.equal(h.saved.length, 1, "saved reported once");
    await h.settle(1, "ok"); // and so does the retry
    assert.equal(h.saved.length, 1, "never reported twice");
    assert.equal(h.saver.snapshot().reserved, 0);
  });

  test("a lost response (server applied the write, network dropped the reply) yields exactly one credit", async () => {
    // A fake server that is idempotent the way the real route is: only the first write is "new".
    let credits = 0;
    let applied = false;
    const sent: LessonSaveItem[] = [];
    const saved: LessonSaveItem[] = [];
    const timers: Array<() => void> = [];
    let dropNextReply = true;
    const saver = createLessonProgressSaver<{ completedNow: boolean }>({
      send: async (next) => {
        sent.push(next);
        const completedNow = !applied;
        applied = true;
        if (completedNow) credits += 1;
        if (dropNextReply) {
          dropNextReply = false;
          throw Object.assign(new Error("network"), { status: null });
        }
        return { completedNow };
      },
      isRetryable: isRetryableSaveError,
      schedule: (run) => void timers.push(run),
      onSaved: (done) => saved.push(done),
    });
    saver.enqueue(completed());
    await tick();
    assert.equal(saved.length, 0, "a lost reply is never reported as saved");
    timers.shift()?.();
    await tick();
    assert.equal(sent.length, 2);
    assert.equal(saved.length, 1);
    assert.equal(credits, 1, "one credit, even though the completion was delivered twice");
  });

  test("a definite rejection (403) gives up, saves nothing and offers no retry", async () => {
    const h = harness2();
    h.saver.enqueue(completed());
    await h.settle(0, http(403));
    assert.equal(h.saved.length, 0);
    assert.equal(h.gaveUp.length, 1);
    assert.equal(h.saver.failures().length, 0);
    assert.equal(h.saver.retry("L1"), false);
  });

  test("a rejection during a hide is not deferred", async () => {
    const h = harness2();
    h.saver.enqueue(item());
    h.saver.enqueue(completed());
    h.saver.flush();
    await h.settle(1, http(401));
    assert.equal(h.gaveUp.length, 1);
    assert.equal(h.saver.snapshot().deferred, 0);
  });

  test("after the retries are used up the completion can be retried by hand", async () => {
    const h = harness2({ backoffMs: [1] });
    h.saver.enqueue(completed());
    await h.settle(0, http(503));
    await h.fireTimer(h.timers.findIndex((t) => t.kind === "retry"));
    await h.settle(1, http(503));
    assert.equal(h.gaveUp.length, 1, "bounded retries");
    assert.equal(h.saved.length, 0, "never reported as saved");
    assert.deepEqual(h.saver.failures().map((f) => f.lessonId), ["L1"]);

    assert.equal(h.saver.retry("L1"), true);
    assert.equal(h.saver.retry("L1"), false, "no double retry while one is outstanding");
    await tick();
    await h.settle(2, "ok");
    assert.equal(h.saved.length, 1);
    assert.equal(h.saver.failures().length, 0);
  });

  test("repeated hide/return cycles cannot retry forever", async () => {
    const h = harness2({ backoffMs: [1] });
    h.saver.enqueue(item());
    h.saver.enqueue(completed());
    h.saver.flush();
    await h.settle(1, http(503)); // deferred (attempts 1)
    h.saver.resume();
    await tick();
    h.saver.flush();
    await h.settle(2, http(503)); // budget used up
    assert.equal(h.gaveUp.length, 1);
    assert.equal(h.saver.failures().length, 1);
  });

  test("a save is never delivered under a different viewer", async () => {
    const viewer: { key: string | undefined } = { key: "guest" };
    const h = harness2({ viewer });
    h.saver.enqueue(item({ viewerKey: "guest" }));
    h.saver.enqueue(completed()); // viewerKey set below via a second enqueue
    h.saver.enqueue({ ...completed("L2"), viewerKey: "guest" });
    viewer.key = "member"; // account changed while the saves were queued
    await h.settle(0, "ok");
    await h.settle(1, "ok"); // L1's completion (sent without a viewer tag) goes through
    const delivered = h.sent.filter((s) => s.lessonId === "L2");
    assert.equal(delivered.length, 0, "the guest's completion is not sent as the member");
    assert.equal(h.gaveUp.some((g) => g.item.lessonId === "L2"), true);
    assert.equal(h.saved.filter((s) => s.lessonId === "L2").length, 0);
  });

  test("a held completion and its retry are isolated from another viewer on the same lesson", async () => {
    const viewer = { key: "member-a" };
    const h = harness2({ viewer });
    assert.equal(h.saver.enqueue({ ...completed(), viewerKey: viewer.key }), true);
    viewer.key = "member-b";
    assert.equal(h.saver.enqueue({ ...completed(), viewerKey: viewer.key }), true);
    await h.settle(0, "ok");
    assert.equal(h.sent[1]?.viewerKey, "member-b");
    assert.equal(h.saver.retry("L1"), false);
    await h.settle(1, "ok");
    assert.deepEqual(h.saved.map((entry) => entry.viewerKey), ["member-a", "member-b"]);
  });

  test("progress saves are still never retried", async () => {
    const h = harness2();
    h.saver.enqueue(item());
    await h.settle(0, http(503));
    assert.equal(h.timers.length, 0);
    assert.equal(h.saver.failures().length, 0);
  });
});

describe("flush after the page returns, and pagehide with a deferred completion", () => {
  test("a flush request that fails after the page is visible again goes straight back to the queue", async () => {
    const h = harness2();
    h.saver.enqueue(item()); // ordinary save in flight
    h.saver.enqueue(completed());
    h.saver.flush(); // hidden
    h.saver.resume(); // back within seconds, before the flush request settles
    await h.settle(1, http(503)); // the flush request now fails
    assert.equal(h.saver.snapshot().deferred, 0, "nothing is left waiting for a resume that already happened");
    await h.settle(0, "ok"); // the ordinary save finishes, so the queue can pump the completion again
    await tick();
    assert.equal(h.sent.filter((s) => s.kind === "completed").length, 2, "the completion is re-sent");
    await h.settle(2, "ok");
    assert.equal(h.saved.filter((s) => s.kind === "completed").length, 1);
    assert.equal(h.saver.snapshot().reserved, 0, "no stuck reservation");
  });

  test("closing the page sends a completion that an earlier hide deferred", async () => {
    const h = harness2();
    h.saver.enqueue(item());
    h.saver.enqueue(completed());
    h.saver.flush(); // hidden
    await h.settle(1, http(503)); // deferred while hidden
    assert.equal(h.saver.snapshot().deferred, 1);
    h.saver.flush(); // pagehide
    assert.equal(h.sent.filter((s) => s.kind === "completed").length, 2, "sent again, not forgotten");
    assert.equal(h.saver.snapshot().deferred, 0);
    await h.settle(2, "ok");
    assert.equal(h.saved.filter((s) => s.kind === "completed").length, 1);
  });

  test("a completion can always be asked for again once it is saved or given up", async () => {
    const h = harness2();
    h.saver.enqueue(completed());
    await h.settle(0, "ok");
    assert.equal(h.saver.enqueue(completed()), true, "reservation released after success");
  });
});
