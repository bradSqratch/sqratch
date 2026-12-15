/**
 * Cross-account isolation for lesson mutations, driven through the real route handlers against a
 * disposable local PostgreSQL. Only next-auth's `getServerSession` is replaced (it needs a Next.js
 * request scope); everything else, including cookie handling, the viewer tag, the database writes
 * and the reward ledger, is the production code.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHmac, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { realDbTest } from "./helpers/real-db";
import { buildLearningWorld, type LearningWorld } from "./helpers/learning-world";

const { skipReason } = realDbTest("VIEWER_ISOLATION_REAL_DB");
const require = createRequire(import.meta.url);

// `server-only` only exists inside a Next.js build; outside one it would throw on import.
const nodeModule = require("node:module") as { _load: (request: string, ...rest: unknown[]) => unknown };
const originalLoad = nodeModule._load;
nodeModule._load = function (this: unknown, request: string, ...rest: unknown[]) {
  return request === "server-only" ? {} : originalLoad.call(this, request, ...rest);
};

type Viewer = { userId?: string; sessionId?: string };
let currentUserId: string | null = null;
const authStub = async () => (currentUserId ? { user: { id: currentUserId } } : null);

async function routes() {
  // `next-auth` re-exports this through a getter; replace the underlying implementation instead.
  const nextAuthImpl = require("next-auth/next");
  nextAuthImpl.getServerSession = authStub;
  const progress = await import("../src/app/api/progress/lesson/route");
  const lessonRoute = await import("../src/app/api/public/experience/[experienceSlug]/lessons/[lessonId]/route");
  const checkpoint = await import("../src/app/api/public/experience/[experienceSlug]/lessons/[lessonId]/checkpoint/route");
  return { progress, lessonRoute, checkpoint };
}

function req(url: string, viewer: Viewer, init: { method?: string; body?: unknown } = {}) {
  currentUserId = viewer.userId ?? null;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (viewer.sessionId) headers.cookie = `sqr_session=${viewer.sessionId}`;
  return new NextRequest(`http://localhost${url}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function cookieOf(response: Response): string | null {
  const header = response.headers.get("set-cookie");
  const match = header?.match(/sqr_session=([^;]+)/);
  return match ? match[1] : null;
}

async function openLesson(world: LearningWorld, viewer: Viewer) {
  const { lessonRoute } = await routes();
  const lessonId = world.lessons[0].id;
  const response = await lessonRoute.GET(
    req(`/api/public/experience/${world.experience.slug}/lessons/${lessonId}`, viewer),
    { params: Promise.resolve({ experienceSlug: world.experience.slug, lessonId }) },
  );
  const json = await response.json();
  const minted = cookieOf(response);
  return { tag: json.data.viewerTag as string | null, sessionId: minted ?? viewer.sessionId, status: response.status };
}

async function save(
  world: LearningWorld,
  viewer: Viewer,
  tag: unknown,
  patch: { seconds?: number; completed?: boolean; eventName?: string } = {},
) {
  const { progress } = await routes();
  const response = await progress.POST(
    req("/api/progress/lesson", viewer, {
      method: "POST",
      body: {
        lessonId: world.lessons[0].id,
        lastPositionSeconds: patch.seconds ?? 96,
        isCompleted: patch.completed ?? true,
        eventName: patch.eventName ?? "lesson_completed",
        progressPercent: 96,
        viewerTag: tag,
      },
    }),
  );
  return { status: response.status, json: await response.json(), setCookie: cookieOf(response) };
}

async function rows(world: LearningWorld, who: { userId?: string; sessionId?: string }) {
  const { prisma } = world;
  const lessonId = world.lessons[0].id;
  const progressRows = await prisma.lessonProgress.findMany({
    where: { lessonId, ...(who.userId ? { userId: who.userId } : { sessionId: who.sessionId }) },
  });
  const events = await prisma.analyticsEvent.findMany({
    where: { lessonId, ...(who.userId ? { userId: who.userId } : { sessionId: who.sessionId }) },
    select: { name: true },
  });
  const ledger = who.userId ? await world.ledger(who.userId) : null;
  return { progress: progressRows, events: events.map((e) => e.name), ledger };
}

const nothing = async (world: LearningWorld, who: { userId?: string; sessionId?: string }, label: string) => {
  const r = await rows(world, who);
  assert.equal(r.progress.length, 0, `${label}: no LessonProgress`);
  assert.equal(r.events.length, 0, `${label}: no analytics events`);
  if (r.ledger) {
    assert.equal(r.ledger.rows.length, 0, `${label}: no ledger rows`);
    assert.equal(r.ledger.spendable, 0, `${label}: no points`);
  }
};

const worlds: LearningWorld[] = [];
async function world() {
  const w = await buildLearningWorld({ lessonRewards: [5], courseReward: 10 });
  worlds.push(w);
  return w;
}
after(async () => {
  for (const w of worlds) {
    await w.prisma.analyticsEvent.deleteMany({ where: { lessonId: { in: w.lessons.map((l) => l.id) } } }).catch(() => undefined);
    await w.cleanup().catch(() => undefined);
  }
  const { default: prisma } = await import("../src/lib/prisma");
  await prisma.$disconnect();
});

describe("viewer isolation: a queued lesson save is never credited to a different viewer", { skip: skipReason }, () => {
  test("member A -> member B: 409 VIEWER_CHANGED, nothing is written for either account", async () => {
    const w = await world();
    const a = await w.newUser("a");
    const b = await w.newUser("b");
    const page = await openLesson(w, { userId: a.id });
    assert.ok(page.tag, "page opened with a tag");
    const stale = await save(w, { userId: b.id }, page.tag);
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, "VIEWER_CHANGED");
    await nothing(w, { userId: b.id }, "member B");
    await nothing(w, { userId: a.id }, "member A");
  });

  test("member A -> signed out: refused, nothing written, and no guest rows created", async () => {
    const w = await world();
    const a = await w.newUser("a");
    const page = await openLesson(w, { userId: a.id });
    const guest = await w.anonSession();
    const stale = await save(w, { sessionId: guest }, page.tag);
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, "VIEWER_CHANGED");
    await nothing(w, { sessionId: guest }, "signed-out session");
    await nothing(w, { userId: a.id }, "member A");
  });

  test("guest A -> guest B (cookie replaced): refused, B's session stays empty", async () => {
    const w = await world();
    const pageA = await openLesson(w, {});
    assert.ok(pageA.sessionId && pageA.tag, "guest page minted a session and a tag");
    const sessionB = await w.anonSession();
    const stale = await save(w, { sessionId: sessionB }, pageA.tag);
    assert.equal(stale.status, 409);
    await nothing(w, { sessionId: sessionB }, "guest B");
    await nothing(w, { sessionId: pageA.sessionId }, "guest A");
  });

  test("guest -> member through the legitimate transfer: saved guest rows move, an unsaved guest save is refused", async () => {
    const w = await world();
    const member = await w.newUser("member");
    const page = await openLesson(w, {});
    const sessionId = page.sessionId!;
    const saved = await save(w, { sessionId }, page.tag, { completed: false, eventName: "lesson_progress", seconds: 40 });
    assert.equal(saved.status, 200);
    assert.equal((await rows(w, { sessionId })).progress.length, 1, "guest progress saved under the guest session");

    const { transferAnonymousState } = await import("../src/lib/anonymous-transfer");
    await transferAnonymousState({ userId: member.id, userEmail: null, sessionId });
    const moved = await rows(w, { userId: member.id });
    assert.equal(moved.progress.length, 1, "the saved guest progress is now the member's");
    assert.equal(moved.progress[0].lastPositionSeconds, 40);

    // The page opened as a guest; its queued completion must not be replayed as the member.
    const stale = await save(w, { userId: member.id, sessionId }, page.tag);
    assert.equal(stale.status, 409);
    assert.equal((await rows(w, { userId: member.id })).progress[0].isCompleted, false);
    assert.equal((await rows(w, { userId: member.id })).ledger!.rows.length, 0);
  });

  test("another member cannot claim leftovers or relink a session from a partial transfer", async () => {
    const w = await world();
    const a = await w.newUser("a");
    const b = await w.newUser("b");
    const sessionId = await w.anonSession();
    const { transferAnonymousState } = await import("../src/lib/anonymous-transfer");
    await transferAnonymousState({ userId: a.id, sessionId });
    await w.prisma.lessonProgress.create({
      data: { sessionId, lessonId: w.lessons[0].id, lastPositionSeconds: 96, isCompleted: true },
    });

    const result = await transferAnonymousState({ userId: b.id, sessionId, unlockKeys: [sessionId] });
    assert.equal(result.mergedLessons, 0);
    await nothing(w, { userId: b.id }, "unrelated member");
    assert.equal((await rows(w, { sessionId })).progress.length, 1);
    assert.equal((await w.prisma.userSession.findUniqueOrThrow({ where: { id: sessionId } })).userId, a.id);

    const retried = await transferAnonymousState({ userId: a.id, sessionId });
    assert.equal(retried.mergedLessons, 1);
    assert.equal((await rows(w, { userId: a.id })).ledger!.spendable, 15);
  });

  test("concurrent sign-ins can claim an anonymous session for only one member", async () => {
    const w = await world();
    const a = await w.newUser("a");
    const b = await w.newUser("b");
    const sessionId = await w.anonSession();
    await w.prisma.lessonProgress.create({
      data: { sessionId, lessonId: w.lessons[0].id, lastPositionSeconds: 96, isCompleted: true },
    });
    const { transferAnonymousState } = await import("../src/lib/anonymous-transfer");
    const transfers = await Promise.all([a, b].map(({ id }) => transferAnonymousState({ userId: id, sessionId })));
    const owner = (await w.prisma.userSession.findUniqueOrThrow({ where: { id: sessionId } })).userId;
    assert.ok(owner === a.id || owner === b.id);
    assert.equal(transfers.reduce((total, result) => total + result.mergedLessons, 0), 1);
    assert.equal((await rows(w, { userId: owner })).ledger!.spendable, 15);
    await nothing(w, { userId: owner === a.id ? b.id : a.id }, "other sign-in");
  });

  for (const first of ["guest save", "transfer"] as const) {
    test(`guest save overlaps sign-in with ${first} first in the session lock queue`, async () => {
      const w = await world();
      const a = await w.newUser("a");
      const b = await w.newUser("b");
      const sessionId = await w.anonSession();
      const guest = await openLesson(w, { sessionId });
      assert.equal(guest.sessionId, sessionId);
      const partial = await save(w, { sessionId }, guest.tag, {
        completed: false, eventName: "lesson_progress", seconds: 40,
      });
      assert.equal(partial.status, 200);
      const { transferAnonymousState } = await import("../src/lib/anonymous-transfer");
      const claim = () => transferAnonymousState({ userId: a.id, sessionId });
      const finish = () => save(w, { sessionId }, guest.tag);
      let saving!: ReturnType<typeof finish>;
      let claiming!: ReturnType<typeof claim>;
      const saveFirst = first === "guest save";
      try {
        // Hold the row until PostgreSQL confirms the first update is waiting on
        // us and the second on the first. Both callers have now seen a guest.
        await w.prisma.$transaction(async (tx) => {
          const [gate] = await tx.$queryRaw<{ pid: number }[]>`
            SELECT pg_backend_pid() AS pid FROM "UserSession" WHERE id = ${sessionId} FOR UPDATE`;
          async function waiterBehind(pid: number) {
            const deadline = Date.now() + 3000;
            do {
              const [waiter] = await tx.$queryRaw<{ pid: number }[]>`
                SELECT pid FROM pg_locks WHERE NOT granted AND ${pid}::int = ANY(pg_blocking_pids(pid))`;
              if (waiter) return waiter.pid;
              await new Promise((resolve) => setTimeout(resolve, 10));
            } while (Date.now() < deadline);
            assert.fail(`No blocked update behind PID ${pid} for ${first} first`);
          }
          if (saveFirst) saving = finish();
          else claiming = claim();
          const firstPid = await waiterBehind(gate.pid);
          if (saveFirst) claiming = claim();
          else saving = finish();
          await waiterBehind(firstPid);
        });
      } finally {
        await Promise.allSettled([saving, claiming]);
      }
      const [saved, moved] = await Promise.all([saving, claiming]);
      assert.equal(saved.status, saveFirst ? 200 : 409);
      assert.equal(saved.setCookie, null);
      assert.equal(moved.mergedLessons, 1);
      const initial = await rows(w, { userId: a.id });
      assert.equal(initial.progress.length, 1);
      assert.equal(initial.progress[0].lastPositionSeconds, saveFirst ? 96 : 40);
      assert.equal(initial.progress[0].isCompleted, saveFirst);
      assert.equal(initial.ledger!.spendable, saveFirst ? 15 : 0);
      assert.equal((await save(w, { sessionId }, guest.tag)).status, 409);
      assert.equal((await rows(w, { sessionId })).progress.length, 0);
      assert.equal((await transferAnonymousState({ userId: b.id, sessionId })).mergedLessons, 0);
      assert.equal((await w.prisma.userSession.findUniqueOrThrow({ where: { id: sessionId } })).userId, a.id);
      await nothing(w, { userId: b.id }, "later member");

      // A can resume with a fresh member tag. Retries cannot pay twice.
      const viewer = { userId: a.id, sessionId };
      const member = await openLesson(w, viewer);
      assert.equal((await save(w, viewer, member.tag)).status, 200);
      assert.equal((await claim()).mergedLessons, 0);
      const recovered = await rows(w, viewer);
      assert.equal(recovered.progress.length, 1);
      assert.equal(recovered.progress[0].isCompleted, true);
      assert.equal(recovered.ledger!.rows.length, 2);
      assert.equal(recovered.ledger!.spendable, 15);
      await w.prisma.userSession.delete({ where: { id: sessionId } });
      assert.equal((await save(w, { sessionId }, guest.tag)).status, 409);
      assert.equal(await w.prisma.userSession.count({ where: { id: sessionId } }), 0);
    });
  }

  test("the same member after a valid session renewal is accepted and credited once", async () => {
    const w = await world();
    const a = await w.newUser("a");
    const page = await openLesson(w, { userId: a.id });
    // Renewal keeps the user id; only the (stubbed) session object is new.
    const result = await save(w, { userId: a.id }, page.tag);
    assert.equal(result.status, 200);
    const r = await rows(w, { userId: a.id });
    assert.equal(r.progress[0].isCompleted, true);
    assert.deepEqual(r.events, ["lesson_completed"]);
    assert.equal(r.ledger!.rows.length, 2, "lesson award and course award, once each");
    assert.equal(r.ledger!.spendable, r.ledger!.sum, "the account equals the ledger");
    assert.equal(r.ledger!.sum, 15);
  });

  test("an unchanged member and an unchanged guest are accepted", async () => {
    const w = await world();
    const a = await w.newUser("a");
    const memberPage = await openLesson(w, { userId: a.id });
    assert.equal((await save(w, { userId: a.id }, memberPage.tag, { completed: false, eventName: "lesson_progress", seconds: 10 })).status, 200);

    const guestPage = await openLesson(w, {});
    const guestSave = await save(w, { sessionId: guestPage.sessionId }, guestPage.tag, { completed: false, eventName: "lesson_progress", seconds: 12 });
    assert.equal(guestSave.status, 200);
    assert.equal((await rows(w, { sessionId: guestPage.sessionId })).progress[0].lastPositionSeconds, 12);
  });

  test("a rejected save can be delivered again once the original viewer is back, and is credited exactly once", async () => {
    const w = await world();
    const a = await w.newUser("a");
    const b = await w.newUser("b");
    const page = await openLesson(w, { userId: a.id });
    assert.equal((await save(w, { userId: b.id }, page.tag)).status, 409);
    const retried = await save(w, { userId: a.id }, page.tag);
    assert.equal(retried.status, 200);
    const again = await save(w, { userId: a.id }, page.tag); // lost-response duplicate delivery
    assert.equal(again.status, 200);
    const r = await rows(w, { userId: a.id });
    assert.equal(r.progress.length, 1);
    assert.deepEqual(r.events.filter((n) => n === "lesson_completed"), ["lesson_completed"], "one completion event");
    assert.equal(r.ledger!.rows.length, new Set(r.ledger!.keys).size, "no duplicate ledger keys");
    await nothing(w, { userId: b.id }, "member B");
  });

  test("two tabs of one member crossing the threshold at once produce one completion", async () => {
    const w = await world();
    const a = await w.newUser("a");
    const page = await openLesson(w, { userId: a.id });
    const results = await Promise.all([save(w, { userId: a.id }, page.tag), save(w, { userId: a.id }, page.tag), save(w, { userId: a.id }, page.tag)]);
    assert.ok(results.every((r) => r.status === 200));
    const r = await rows(w, { userId: a.id });
    assert.equal(r.progress.length, 1);
    assert.equal(r.events.filter((n) => n === "lesson_completed").length, 1);
    assert.equal(r.ledger!.rows.length, new Set(r.ledger!.keys).size);
  });

  test("a missing, malformed, tampered or wrong-secret tag writes nothing", async () => {
    const w = await world();
    const a = await w.newUser("a");
    const page = await openLesson(w, { userId: a.id });
    const tampered = page.tag!.slice(0, -1) + (page.tag!.endsWith("A") ? "B" : "A");
    const wrongSecret = createHmac("sha256", "another-secret").update(`u:${a.id}`).digest("base64url");
    const cases: Array<[unknown, string]> = [
      [undefined, "VIEWER_TAG_REQUIRED"],
      ["", "VIEWER_TAG_REQUIRED"],
      [12345, "VIEWER_TAG_REQUIRED"],
      ["not a tag!", "VIEWER_TAG_INVALID"],
      [tampered, "VIEWER_CHANGED"],
      [wrongSecret, "VIEWER_CHANGED"],
    ];
    for (const [tag, code] of cases) {
      const response = await save(w, { userId: a.id }, tag);
      assert.equal(response.status, 409, String(tag));
      assert.equal(response.json.code, code, String(tag));
    }
    await nothing(w, { userId: a.id }, "member A after rejected saves");
  });

  test("a guest session that a member has since used is not the guest that opened the old page", async () => {
    const w = await world();
    const member = await w.newUser("member");
    const pageA = await openLesson(w, {});
    const sessionId = pageA.sessionId!;
    // Member B uses the same browser session, then signs out: the session row is now linked to B.
    await w.prisma.userSession.update({ where: { id: sessionId }, data: { userId: member.id } });
    const stale = await save(w, { sessionId }, pageA.tag);
    assert.equal(stale.status, 409);
    await nothing(w, { sessionId }, "relinked session");
    // A fresh page for the signed-out browser gets a tag that matches the current state.
    const fresh = await openLesson(w, { sessionId });
    assert.notEqual(fresh.sessionId, sessionId, "a new guest gets a fresh session");
    assert.equal((await save(w, { sessionId: fresh.sessionId }, fresh.tag, { completed: false, eventName: "lesson_progress", seconds: 5 })).status, 200);
    await nothing(w, { sessionId }, "earlier session");
  });

  test("a stale guest cookie (session row gone) cannot save under an old tag", async () => {
    const w = await world();
    const page = await openLesson(w, {});
    await w.prisma.userSession.delete({ where: { id: page.sessionId! } }).catch(() => undefined);
    const stale = await save(w, { sessionId: page.sessionId }, page.tag);
    assert.equal(stale.status, 409);
    assert.equal(await w.prisma.userSession.count({ where: { id: page.sessionId! } }), 0, "no session was resurrected");
  });

  test("a checkpoint lesson's once-only completion event ignores events another account left on a shared session", async () => {
    const w = await world();
    const { switchLessonToCheckpoint } = await import("../src/lib/learning-awards");
    await w.publish(w.lessons[0].id, 1);
    await switchLessonToCheckpoint({ lessonId: w.lessons[0].id, ownerUserId: w.ownerUser.id });
    const memberA = await w.newUser("a");
    const memberB = await w.newUser("b");
    const sessionId = await w.anonSession();
    // Member A completed on this browser session: the event carries both A's id and the session.
    await w.prisma.analyticsEvent.create({ data: { name: "lesson_completed", lessonId: w.lessons[0].id, sessionId, userId: memberA.id } });
    // A prior anonymous video end on the same browser also belongs to its historical viewer.
    await w.prisma.analyticsEvent.create({ data: { name: "lesson_completed", lessonId: w.lessons[0].id, sessionId, userId: null } });
    // B watches in two tabs. Neither prior viewer can consume B's one completion event.
    const page = await openLesson(w, { userId: memberB.id, sessionId });
    const results = await Promise.all(Array.from({ length: 4 }, () => save(w, { userId: memberB.id, sessionId }, page.tag)));
    assert.ok(results.every((result) => result.status === 200));
    assert.ok(results.every((result) => result.setCookie === null), "an in-flight save cannot restore an older cookie");
    const mine = await w.prisma.analyticsEvent.findMany({ where: { lessonId: w.lessons[0].id, userId: memberB.id }, select: { name: true } });
    assert.equal(mine.filter((e) => e.name === "lesson_completed").length, 1);
    assert.equal(mine.length, 4);
    assert.equal(await w.prisma.analyticsEvent.count({ where: { lessonId: w.lessons[0].id, sessionId, userId: null, name: "lesson_completed" } }), 1);
  });
});

describe("viewer isolation: checkpoint answers", { skip: skipReason }, () => {
  async function checkpointWorld() {
    const w = await world();
    const { switchLessonToCheckpoint } = await import("../src/lib/learning-awards");
    const published = await w.publish(w.lessons[0].id, 1);
    await switchLessonToCheckpoint({ lessonId: w.lessons[0].id, ownerUserId: w.ownerUser.id });
    return { w, checkpointId: published.checkpointId };
  }
  async function answerAs(w: LearningWorld, viewer: Viewer, tag: unknown, checkpointId: string) {
    const { checkpoint } = await routes();
    const lessonId = w.lessons[0].id;
    const response = await checkpoint.POST(
      req(`/api/public/experience/${w.experience.slug}/lessons/${lessonId}/checkpoint`, viewer, {
        method: "POST",
        body: { checkpointId, selectedIndex: 1, viewerTag: tag },
      }),
      { params: Promise.resolve({ experienceSlug: w.experience.slug, lessonId }) },
    );
    assert.ok(response, "the checkpoint route returned a response");
    return { status: response.status, json: await response.json() };
  }

  test("a correct answer queued for member A is refused when member B holds the cookies", async () => {
    const { w, checkpointId } = await checkpointWorld();
    const a = await w.newUser("a");
    const b = await w.newUser("b");
    const page = await openLesson(w, { userId: a.id });
    const stale = await answerAs(w, { userId: b.id }, page.tag, checkpointId);
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, "VIEWER_CHANGED");
    for (const user of [a, b]) {
      assert.equal(await w.prisma.lessonCheckpointAttempt.count({ where: { userId: user.id } }), 0, "no attempt row");
      assert.equal((await w.ledger(user.id)).rows.length, 0, "no points");
    }
    // The original viewer returns and the same answer is credited exactly once.
    const ok = await answerAs(w, { userId: a.id }, page.tag, checkpointId);
    assert.equal(ok.status, 200);
    assert.equal(ok.json.data.result, "CORRECT");
    const again = await answerAs(w, { userId: a.id }, page.tag, checkpointId);
    assert.equal(again.status, 200);
    const ledger = await w.ledger(a.id);
    assert.equal(ledger.rows.length, new Set(ledger.keys).size, "no duplicate credits");
    assert.equal((await w.ledger(b.id)).rows.length, 0);
  });

  test("a private lesson reports a switched viewer before applying the current account's access gate", async () => {
    const { w, checkpointId } = await checkpointWorld();
    await w.prisma.course.update({ where: { id: w.course.id }, data: { access: "PRIVATE" } });
    const owner = { userId: w.ownerUser.id };
    const other = { userId: (await w.newUser("locked")).id };
    const oldPage = await openLesson(w, owner);
    const currentPage = await openLesson(w, other);
    assert.ok(oldPage.tag && currentPage.tag && oldPage.tag !== currentPage.tag);
    assert.equal((await save(w, other, oldPage.tag)).status, 409);
    assert.equal((await answerAs(w, other, oldPage.tag, checkpointId)).status, 409);
    assert.equal((await save(w, other, currentPage.tag)).status, 403);
    assert.equal((await answerAs(w, other, currentPage.tag, checkpointId)).status, 403);
    await nothing(w, other, "locked viewer");
    assert.equal(await w.prisma.lessonCheckpointAttempt.count({ where: { lessonId: w.lessons[0].id } }), 0);
  });

  test("an answer without a tag, or after signing out, is refused before any sign-in message", async () => {
    const { w, checkpointId } = await checkpointWorld();
    const a = await w.newUser("a");
    const page = await openLesson(w, { userId: a.id });
    const missing = await answerAs(w, { userId: a.id }, undefined, checkpointId);
    assert.equal(missing.status, 409);
    assert.equal(missing.json.code, "VIEWER_TAG_REQUIRED");
    const guest = await w.anonSession();
    const signedOut = await answerAs(w, { sessionId: guest }, page.tag, checkpointId);
    assert.equal(signedOut.status, 409);
    assert.equal(signedOut.json.code, "VIEWER_CHANGED");
    assert.equal(await w.prisma.lessonCheckpointAttempt.count({ where: { userId: a.id } }), 0);
  });
});

void randomUUID;
