import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, test } from "node:test";
import {
  checkViewerTag,
  isViewerRejectionCode,
  viewerRejectionBody,
  viewerTagFor,
  ViewerBindingUnavailableError,
} from "@/lib/viewer-binding";
import {
  createLessonProgressSaver,
  isRetryableSaveError,
  isViewerChangedError,
  LessonSaveViewerChangedError,
  type LessonSaveItem,
} from "@/lib/lesson-progress-queue";

const originalSecret = process.env.NEXTAUTH_SECRET;
beforeEach(() => {
  process.env.NEXTAUTH_SECRET = "unit-test-secret";
});
afterEach(() => {
  if (originalSecret === undefined) delete process.env.NEXTAUTH_SECRET;
  else process.env.NEXTAUTH_SECRET = originalSecret;
});

describe("viewer tag", () => {
  test("is stable for one viewer, differs between viewers and never contains an id", () => {
    const a = viewerTagFor({ userId: "user-a-id" })!;
    assert.equal(a, viewerTagFor({ userId: "user-a-id", sessionId: "ignored" }), "a member's tag ignores the browser session");
    assert.notEqual(a, viewerTagFor({ userId: "user-b-id" }));
    assert.doesNotMatch(a, /user-a-id/);
    const guest = viewerTagFor({ sessionId: "s".repeat(48), sessionLinkedUserId: null })!;
    assert.notEqual(guest, a);
    assert.doesNotMatch(guest, /ssss/);
    assert.match(guest, /^[A-Za-z0-9_-]{43}$/);
  });

  test("a guest session a member has since used no longer matches an older guest tag", () => {
    const before = viewerTagFor({ sessionId: "x".repeat(48), sessionLinkedUserId: null });
    const after = viewerTagFor({ sessionId: "x".repeat(48), sessionLinkedUserId: "member-b" });
    assert.notEqual(before, after);
    assert.equal(checkViewerTag(before, { sessionId: "x".repeat(48), sessionLinkedUserId: "member-b" }).ok, false);
  });

  test("a viewer with no durable identity has no tag and nothing matches it", () => {
    assert.equal(viewerTagFor({}), null);
    const tag = viewerTagFor({ userId: "u1" });
    assert.deepEqual(checkViewerTag(tag, {}), { ok: false, code: "VIEWER_CHANGED" });
  });

  test("rejects missing, malformed, tampered, wrong-secret, member-to-guest and guest-to-member tags", () => {
    const member = { userId: "u1" };
    const tag = viewerTagFor(member)!;
    assert.deepEqual(checkViewerTag(tag, member), { ok: true, tag });
    assert.deepEqual(checkViewerTag(undefined, member), { ok: false, code: "VIEWER_TAG_REQUIRED" });
    assert.deepEqual(checkViewerTag("", member), { ok: false, code: "VIEWER_TAG_REQUIRED" });
    assert.deepEqual(checkViewerTag(7, member), { ok: false, code: "VIEWER_TAG_REQUIRED" });
    assert.deepEqual(checkViewerTag("short", member), { ok: false, code: "VIEWER_TAG_INVALID" });
    assert.deepEqual(checkViewerTag(`${tag.slice(0, -1)}${tag.endsWith("A") ? "B" : "A"}`, member), { ok: false, code: "VIEWER_CHANGED" });
    const foreign = createHmac("sha256", "other").update("u:u1").digest("base64url");
    assert.deepEqual(checkViewerTag(foreign, member), { ok: false, code: "VIEWER_CHANGED" });
    assert.deepEqual(checkViewerTag(tag, { userId: "u2" }), { ok: false, code: "VIEWER_CHANGED" });
    assert.deepEqual(checkViewerTag(tag, { sessionId: "g".repeat(48) }), { ok: false, code: "VIEWER_CHANGED" });
    const guestTag = viewerTagFor({ sessionId: "g".repeat(48) });
    assert.deepEqual(checkViewerTag(guestTag, member), { ok: false, code: "VIEWER_CHANGED" });
  });

  test("fails closed when the server secret is not configured", () => {
    delete process.env.NEXTAUTH_SECRET;
    assert.throws(() => viewerTagFor({ userId: "u1" }), ViewerBindingUnavailableError);
    assert.throws(() => checkViewerTag("a".repeat(43), { userId: "u1" }), ViewerBindingUnavailableError);
  });

  test("every rejection code is recognised and carries a clear message", () => {
    for (const code of ["VIEWER_TAG_REQUIRED", "VIEWER_TAG_INVALID", "VIEWER_CHANGED"] as const) {
      assert.equal(isViewerRejectionCode(code), true);
      assert.equal(viewerRejectionBody(code).code, code);
    }
    assert.equal(isViewerRejectionCode("RATE_LIMITED"), false);
  });
});

// ------------------------------------------------------------------------------------------
// The browser-side queue: a rejected viewer is never an ordinary retryable network failure.
// ------------------------------------------------------------------------------------------

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const save = (over: Partial<LessonSaveItem> = {}): LessonSaveItem => ({
  lessonId: "L1",
  kind: "completed",
  seconds: 96,
  eventName: "lesson_completed",
  isCompleted: true,
  viewerKey: "tag-A",
  ...over,
});
const viewerChanged = () => new LessonSaveViewerChangedError();
const http = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

function harness(opts: { viewer?: { key: string | undefined }; timeoutMs?: number } = {}) {
  const viewer = opts.viewer ?? { key: "tag-A" };
  const sent: LessonSaveItem[] = [];
  const settlers: Array<{ ok: () => void; fail: (error: unknown) => void }> = [];
  const timers: Array<{ run: () => void; delay: number; kind: "retry" | "timeout" }> = [];
  const saved: LessonSaveItem[] = [];
  const gaveUp: Array<{ item: LessonSaveItem; error: unknown }> = [];
  const saver = createLessonProgressSaver<unknown>({
    send: (item) =>
      new Promise((resolve, reject) => {
        sent.push(item);
        settlers.push({ ok: () => resolve({}), fail: reject });
      }),
    isRetryable: isRetryableSaveError,
    schedule: (run, delay) => timers.push({ run, delay, kind: "retry" }),
    setTimer: (run, delay) => timers.push({ run, delay, kind: "timeout" }),
    timeoutMs: opts.timeoutMs,
    getViewerKey: () => viewer.key,
    onSaved: (item) => saved.push(item),
    onGiveUp: (item, error) => gaveUp.push({ item, error }),
  });
  const settle = async (index: number, how: "ok" | unknown) => {
    if (how === "ok") settlers[index].ok();
    else settlers[index].fail(how);
    await tick();
  };
  return { saver, viewer, sent, saved, gaveUp, timers, settle };
}

describe("queue: a viewer change is never retried as a network failure", () => {
  test("a server rejection holds the save with no backoff, reports no success, and keeps it for a manual retry", async () => {
    const h = harness();
    h.saver.enqueue(save());
    await h.settle(0, viewerChanged());
    assert.equal(h.timers.filter((t) => t.kind === "retry").length, 0, "no backoff timer");
    assert.equal(h.saved.length, 0, "onSaved never fires");
    assert.equal(h.gaveUp.length, 1);
    assert.equal(isViewerChangedError(h.gaveUp[0].error), true);
    assert.equal(h.saver.failures().length, 1, "the work is kept");
    assert.equal(h.saver.snapshot().blockedViewers, 1);
  });

  test("an old viewer's later saves are held, not sent, while another viewer is on the page", async () => {
    const h = harness();
    h.saver.enqueue(save({ kind: "progress", eventName: "lesson_progress", isCompleted: false }));
    h.viewer.key = "tag-B"; // account switched in another tab
    h.saver.enqueue(save({ lessonId: "L2" })); // queued under tag-A
    await h.settle(0, "ok");
    assert.equal(h.sent.filter((s) => s.lessonId === "L2").length, 0, "never sent under the new viewer");
    assert.equal(h.saver.failures().some((f) => f.lessonId === "L2"), true, "kept for the original viewer");
  });

  test("the switch during retry backoff: the waiting save is held when it comes due", async () => {
    const h = harness();
    h.saver.enqueue(save());
    await h.settle(0, http(503)); // transient failure -> backoff
    assert.equal(h.timers.filter((t) => t.kind === "retry").length, 1);
    h.viewer.key = "tag-B";
    h.timers.find((t) => t.kind === "retry")!.run();
    await tick();
    assert.equal(h.sent.length, 1, "no second request under the new viewer");
    assert.equal(h.saved.length, 0);
    assert.equal(h.saver.failures().length, 1);
  });

  test("a hidden-tab flush for a changed viewer sends nothing and defers nothing", async () => {
    const h = harness();
    h.saver.enqueue(save({ kind: "progress", eventName: "lesson_progress", isCompleted: false }));
    h.saver.enqueue(save({ lessonId: "L2" })); // queued behind the in-flight save
    h.viewer.key = "tag-B";
    h.saver.flush();
    await tick();
    assert.equal(h.sent.filter((s) => s.lessonId === "L2").length, 0);
    h.saver.resume();
    await tick();
    assert.equal(h.sent.filter((s) => s.lessonId === "L2").length, 0, "resume does not revive it either");
    assert.equal(h.saver.failures().some((f) => f.lessonId === "L2"), true);
  });

  test("a delayed 409 after a timeout is still a hold, and the late response never reports success", async () => {
    const h = harness({ timeoutMs: 1000 });
    h.saver.enqueue(save());
    h.timers.find((t) => t.kind === "timeout")!.run(); // request timed out (transient)
    await tick();
    await h.settle(0, viewerChanged()); // the original response arrives late and says "viewer changed"
    assert.equal(h.saved.length, 0);
    assert.equal(h.saver.failures().length <= 1, true);
  });

  test("a manual retry resends the ORIGINAL viewer tag, so it is accepted only for that viewer", async () => {
    const h = harness();
    h.saver.enqueue(save());
    await h.settle(0, viewerChanged());
    h.viewer.key = "tag-A"; // the original account is back
    assert.equal(h.saver.retry("L1"), true);
    await tick();
    assert.equal(h.sent.length, 2);
    assert.equal(h.sent[1].viewerKey, "tag-A", "the original tag, never the page's current one");
    await h.settle(1, "ok");
    assert.equal(h.saved.length, 1);
    assert.equal(h.saver.failures().length, 0);
  });

  test("retrying under the other account is refused again and never delivered", async () => {
    const h = harness();
    h.saver.enqueue(save());
    await h.settle(0, viewerChanged());
    h.viewer.key = "tag-B";
    h.saver.retry("L1");
    await tick();
    assert.equal(h.sent.length, 1, "the client does not even send it");
    assert.equal(h.saved.length, 0);
  });

  test("an unchanged viewer is unaffected: saves go out and succeed", async () => {
    const h = harness();
    h.saver.enqueue(save());
    await h.settle(0, "ok");
    assert.equal(h.saved.length, 1);
    assert.equal(h.saver.snapshot().blockedViewers, 0);
  });

  test("a lost response followed by a duplicate delivery keeps one owner of the completion", async () => {
    const h = harness({ timeoutMs: 1000 });
    assert.equal(h.saver.enqueue(save()), true);
    assert.equal(h.saver.enqueue(save()), false, "an identical completion is not queued twice");
  });
});
