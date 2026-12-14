import "./env-setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { NextRequest } from "next/server";
import { getExperienceAccessContextImpl } from "../src/lib/experience-access";
import {
  recordExperienceViewSafely,
  resolveExperienceSessionId,
} from "../src/lib/public-experience-view";

const experience = {
  id: "exp",
  slug: "wine",
  title: "Wine",
  isActive: true,
  description: null,
  coverImageUrl: null,
  whyVideoSource: null,
  whyYoutubeUrl: null,
  whyVideoUploadUrl: null,
  qaDailyQuestionLimit: 1,
  creator: {
    id: "creator",
    userId: "owner",
    displayName: null,
    bio: null,
    avatarUrl: null,
    user: { name: null },
  },
  campaigns: [{ campaignId: "camp", campaign: { brand: { id: "b" } } }],
};

function accessDeps(opts: {
  cookieId: string | null;
  sessionRow: unknown;
  unlockFor?: string;
  userId?: string | null;
}) {
  const lookups: unknown[] = [];
  return {
    lookups,
    deps: {
      getViewer: async () => ({
        session: null,
        userId: opts.userId ?? null,
        sessionId: opts.cookieId,
      }),
      findExperience: (async () => experience) as never,
      getViewerSession: (async () => opts.sessionRow) as never,
      findUnlock: (async (args: { where: { anonKey?: string } }) => {
        lookups.push(args.where.anonKey);
        return args.where.anonKey && args.where.anonKey === opts.unlockFor
          ? { id: "u" }
          : null;
      }) as never,
    },
  };
}

test("a stale session cookie is dropped: no session id, no anonymous unlock", async () => {
  const { deps, lookups } = accessDeps({
    cookieId: "stale-id",
    sessionRow: null,
    unlockFor: "stale-id",
  });
  const access = await getExperienceAccessContextImpl("wine", undefined, deps);
  assert.ok(access);
  assert.equal(access.staleSessionCookie, true);
  assert.equal(access.viewer.sessionId, null);
  assert.equal(access.hasUnlockedCampaign, false);
  assert.deepEqual(lookups, [], "the stale anonKey must never be looked up");
  // Anonymous visitors can never reach private material anyway.
  assert.equal(access.canAccessPrivate, false);
  assert.equal(access.storedCampaignId, null);
});

test("a live session cookie is unchanged", async () => {
  const { deps } = accessDeps({
    cookieId: "live",
    sessionRow: { campaignId: "camp", qrCode: null, userId: null },
    unlockFor: "live",
  });
  const access = await getExperienceAccessContextImpl("wine", undefined, deps);
  assert.ok(access);
  assert.equal(access.staleSessionCookie, false);
  assert.equal(access.viewer.sessionId, "live");
  assert.equal(access.hasUnlockedCampaign, true);
  assert.equal(access.storedCampaignId, "camp");
});

test("no cookie at all is not reported as stale", async () => {
  const { deps } = accessDeps({ cookieId: null, sessionRow: null });
  const access = await getExperienceAccessContextImpl("wine", undefined, deps);
  assert.equal(access?.staleSessionCookie, false);
});

test("a signed-in viewer keeps their user unlock even with a stale cookie", async () => {
  const { deps } = accessDeps({
    cookieId: "stale-id",
    sessionRow: null,
    userId: "u1",
    unlockFor: "ignored",
  });
  const access = await getExperienceAccessContextImpl("wine", undefined, deps);
  assert.equal(access?.staleSessionCookie, true);
  assert.equal(access?.viewer.userId, "u1");
});

test("a stale cookie mints a fresh session through ensureSession(forceNew)", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const ensureSession = (async (o: Record<string, unknown>) => {
    calls.push(o);
    return "fresh-id";
  }) as never;
  const id = await resolveExperienceSessionId({
    access: {
      viewer: { sessionId: null, userId: null },
      staleSessionCookie: true,
    },
    request: {} as NextRequest,
    campaignId: null,
    ensureSession,
  });
  assert.equal(id, "fresh-id");
  assert.equal(calls[0].forceNew, true);
  assert.equal(calls[0].campaignId, null, "no campaign inherited");
});

test("a live session is reused and ensureSession is not called", async () => {
  let called = false;
  const id = await resolveExperienceSessionId({
    access: { viewer: { sessionId: "live", userId: null } },
    request: {} as NextRequest,
    campaignId: "camp",
    ensureSession: (async () => {
      called = true;
      return "x";
    }) as never,
  });
  assert.equal(id, "live");
  assert.equal(called, false);
});

test("a first-time visitor (no cookie) is not forced to a new id by the stale path", async () => {
  const calls: Array<Record<string, unknown>> = [];
  await resolveExperienceSessionId({
    access: { viewer: { sessionId: null, userId: null }, staleSessionCookie: false },
    request: {} as NextRequest,
    campaignId: "camp",
    ensureSession: (async (o: Record<string, unknown>) => {
      calls.push(o);
      return "new";
    }) as never,
  });
  assert.equal(calls[0].forceNew, false);
});

test("a failed tracking write is isolated and logged, not thrown", async () => {
  const errors: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void errors.push(args);
  try {
    const ok = await recordExperienceViewSafely(
      {
        request: {} as NextRequest,
        name: "experience_view",
        experienceId: "exp",
        sessionId: "s",
        userId: null,
      },
      (async () => {
        throw new Error("FK violation");
      }) as never,
    );
    assert.equal(ok, false);
  } finally {
    console.error = original;
  }
  assert.equal(errors.length, 1);
  const context = errors[0][1] as { experienceId: string; sessionId: string };
  assert.equal(context.experienceId, "exp");
  assert.equal(context.sessionId, "s");
});

test("a successful tracking write reports true", async () => {
  const ok = await recordExperienceViewSafely(
    { request: {} as NextRequest, name: "experience_view" },
    (async () => undefined) as never,
  );
  assert.equal(ok, true);
});

const DEAD_ID = "a".repeat(48);

test("ensureViewerSession never recreates a dead cookie's session id", async () => {
  const prismaModule = await import("../src/lib/prisma");
  const prisma = prismaModule.default as unknown as {
    userSession: { findUnique: unknown; upsert: unknown };
  };
  const sessionModule = await import("../src/lib/session");
  const originalFind = prisma.userSession.findUnique;
  const originalUpsert = prisma.userSession.upsert;
  const upserts: string[] = [];
  const cookieRequest = {
    cookies: { get: (name: string) => (name === "sqr_session" ? { value: DEAD_ID } : undefined) },
    headers: new Headers(),
  } as unknown as NextRequest;
  try {
    prisma.userSession.findUnique = async () => null;
    prisma.userSession.upsert = async (args: { where: { id: string } }) => {
      upserts.push(args.where.id);
      return {};
    };
    const id = await sessionModule.ensureViewerSession({ request: cookieRequest });
    assert.notEqual(id, DEAD_ID);
    assert.deepEqual(upserts, [id]);

    upserts.length = 0;
    prisma.userSession.findUnique = async () => ({ id: DEAD_ID });
    const kept = await sessionModule.ensureViewerSession({ request: cookieRequest });
    assert.equal(kept, DEAD_ID, "a live session id is reused");
  } finally {
    prisma.userSession.findUnique = originalFind;
    prisma.userSession.upsert = originalUpsert;
  }
});
