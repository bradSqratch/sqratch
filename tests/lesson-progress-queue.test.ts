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
