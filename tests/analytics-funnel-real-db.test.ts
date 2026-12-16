process.env.APP_ENCRYPTION_KEY ||= "dummy-encryption-key-at-least-32-chars-long";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { realDbTest } from "./helpers/real-db";

const { skipReason } = realDbTest("ANALYTICS_FUNNEL_REAL_DB");
const at = (iso: string) => new Date(iso);
const FROM = at("2026-03-10T00:00:00.000Z");
const TO = at("2026-03-12T23:59:59.999Z");
const IN1 = at("2026-03-11T12:00:00.000Z");
const BEFORE = new Date(FROM.getTime() - 1);
const AFTER = new Date(TO.getTime() + 1);
const inPeriod = (d: Date | null | undefined) => !!d && d >= FROM && d <= TO;
const RANGE = "dateFrom=2026-03-10&dateTo=2026-03-12";

test("funnel figures equal direct reads of the tables, per tenant, boundary and basis", { skip: skipReason }, async () => {
  const { default: prisma } = await import("../src/lib/prisma");
  const { buildFunnelStageCounts } = await import("../src/lib/analytics-funnel");
  const { brandFunnelGetImpl } = await import("../src/app/api/brand/analytics/funnel/route");
  const { creatorFunnelGetImpl } = await import("../src/app/api/creator/analytics/funnel/route");
  const key = randomUUID().slice(0, 8);

  const mkUser = (tag: string) => prisma.user.create({ data: { email: `${key}-${tag}@example.test` } });
  const [admin, creatorUserP, creatorUserQ, learner1, learner2, learner3] = await Promise.all(
    ["admin", "p", "q", "l1", "l2", "l3"].map(mkUser),
  );
  const brandA = await prisma.brand.create({ data: { name: `A ${key}`, slug: `a-${key}` } });
  const brandB = await prisma.brand.create({ data: { name: `B ${key}`, slug: `b-${key}` } });
  const camp = (brandId: string, tag: string) =>
    prisma.campaign.create({ data: { name: `${tag} ${key}`, slug: `${tag}-${key}`, brandId, createdById: admin.id } });
  const [a1, a2, b1] = [await camp(brandA.id, "a1"), await camp(brandA.id, "a2"), await camp(brandB.id, "b1")];
  const profileP = await prisma.creatorProfile.create({ data: { userId: creatorUserP.id } });
  const profileQ = await prisma.creatorProfile.create({ data: { userId: creatorUserQ.id } });
  const exp = (creatorId: string, tag: string) => prisma.experience.create({ data: { creatorId, title: `${tag} ${key}`, slug: `${tag}-${key}` } });
  const [e1, e2, e3] = [await exp(profileP.id, "e1"), await exp(profileP.id, "e2"), await exp(profileQ.id, "e3")];
  const lessonIn = async (experienceId: string) => {
    const course = await prisma.course.create({ data: { experienceId, title: key } });
    return prisma.lesson.create({ data: { courseId: course.id, title: "L", videoSource: "YOUTUBE", youtubeUrl: "https://youtu.be/x" } });
  };
  const [l1, l2, l3] = [await lessonIn(e1.id), await lessonIn(e2.id), await lessonIn(e3.id)];
  const qr = await prisma.qRCode.create({ data: { qrCodeData: `qr-${key}`, campaignId: a1.id, createdById: admin.id } });
  const connA = await prisma.commerceConnection.create({ data: { brandId: brandA.id, provider: "SHOPIFY", status: "CONNECTED", displayName: "S", externalAccountId: `${key}-a.myshopify.com` } });
  const connB = await prisma.commerceConnection.create({ data: { brandId: brandB.id, provider: "SHOPIFY", status: "CONNECTED", displayName: "S", externalAccountId: `${key}-b.myshopify.com` } });

  try {
    const event = (name: string, createdAt: Date, data: { campaignId?: string; experienceId?: string; userId?: string }) =>
      prisma.analyticsEvent.create({ data: { name, createdAt, ...data } });
    for (const [name, when, d] of [
      ["qr_scan", FROM, { campaignId: a1.id }], ["qr_scan", TO, { campaignId: a1.id }], ["qr_scan", BEFORE, { campaignId: a1.id }],
      ["qr_scan", AFTER, { campaignId: a1.id }], ["qr_scan", IN1, { campaignId: a2.id }], ["qr_scan", IN1, { campaignId: b1.id }],
      ["lesson_started", IN1, { campaignId: a1.id, experienceId: e1.id }], ["lesson_started", IN1, { campaignId: a1.id, experienceId: e1.id, userId: learner1.id }],
      ["lesson_started", IN1, { campaignId: a1.id, experienceId: e1.id, userId: creatorUserP.id }], ["lesson_started", BEFORE, { campaignId: a1.id, experienceId: e1.id }],
      ["lesson_started", IN1, { campaignId: a2.id, experienceId: e2.id }], ["lesson_started", IN1, { campaignId: b1.id, experienceId: e3.id }],
      ["lesson_completed", IN1, { campaignId: a1.id, experienceId: e1.id }], ["lesson_completed", IN1, { campaignId: b1.id, experienceId: e3.id }],
      ["experience_view", IN1, { experienceId: e1.id }], ["experience_view", IN1, { experienceId: e1.id, userId: learner1.id }],
      ["experience_view", IN1, { experienceId: e1.id, userId: creatorUserP.id }], ["experience_view", AFTER, { experienceId: e1.id }],
      ["experience_view", FROM, { experienceId: e2.id }], ["experience_view", IN1, { experienceId: e3.id }],
    ] as const) await event(name, when, d);

    for (const [campaignId, createdAt, userId] of [
      [a1.id, IN1, learner1.id], [a1.id, FROM, learner2.id], [a1.id, BEFORE, learner3.id], [a2.id, IN1, learner1.id], [b1.id, IN1, learner1.id],
    ] as const) await prisma.campaignUnlock.create({ data: { campaignId, createdAt, userId, qrCodeId: campaignId === a1.id ? qr.id : null } });

    const progress = (userId: string, lessonId: string, completedAt: Date | null, isCompleted = true) =>
      prisma.lessonProgress.create({ data: { userId, lessonId, isCompleted, completedAt } });
    await progress(learner1.id, l1.id, IN1);
    await progress(learner2.id, l1.id, TO);
    await progress(learner3.id, l1.id, null); // historical: completed, never dated
    await progress(learner1.id, l2.id, null); // historical, other experience of the same creator
    await progress(learner2.id, l2.id, AFTER);
    await progress(creatorUserP.id, l1.id, IN1); // the creator's own activity
    await progress(learner1.id, l3.id, IN1); // another creator's
    await progress(learner3.id, l2.id, null, false); // started, not completed

    const checkpoint = async (lessonId: string) =>
      prisma.lessonCheckpoint.create({ data: { lessonId, version: 1, prompt: "Q", options: ["a", "b"] } });
    const [c1, c2, c3] = [await checkpoint(l1.id), await checkpoint(l2.id), await checkpoint(l3.id)];
    for (const [user, lesson, cp, qualifiedAt] of [
      [learner1, l1, c1, IN1], [learner2, l1, c1, BEFORE], [learner3, l2, c2, FROM], [creatorUserP, l1, c1, IN1], [learner1, l3, c3, IN1],
    ] as const) await prisma.lessonQualification.create({ data: { userId: user.id, lessonId: lesson.id, checkpointId: cp.id, checkpointVersion: 1, qualifiedAt } });

    const click = (n: string, createdAt: Date, attributedBrandId: string | null, entryCampaignId: string | null, experienceId: string, creatorProfileId: string) =>
      prisma.commerceClickAttribution.create({
        data: { tokenHash: `${key}-${n}`, tokenPrefix: n, createdAt, expiresAt: new Date(createdAt.getTime() + 86_400_000), destinationUrl: "https://shop.example.test/p", destinationHost: "shop.example.test", attributedBrandId, entryCampaignId, experienceId, creatorProfileId },
      });
    const clicks = {
      a: await click("a", IN1, brandA.id, a1.id, e1.id, profileP.id),
      b: await click("b", TO, brandA.id, a1.id, e1.id, profileP.id),
      c: await click("c", IN1, brandA.id, a2.id, e2.id, profileP.id),
      d: await click("d", IN1, brandA.id, null, e1.id, profileP.id),
      e: await click("e", IN1, brandB.id, a1.id, e1.id, profileP.id), // multi-sponsor: B's product, A's entry campaign
      f: await click("f", AFTER, brandA.id, a1.id, e1.id, profileP.id),
      g: await click("g", IN1, brandB.id, b1.id, e3.id, profileQ.id),
      h: await click("h", IN1, brandA.id, a1.id, e1.id, profileP.id),
      i: await click("i", IN1, brandA.id, a1.id, e1.id, profileP.id),
      j: await click("j", BEFORE, brandA.id, a1.id, e1.id, profileP.id),
      k: await click("k", IN1, brandA.id, a1.id, e1.id, profileP.id),
    };
    let n = 0;
    const order = (brandId: string, connectionId: string, c: { id: string } | null, status: "PAID" | "PARTIALLY_REFUNDED" | "REFUNDED" | "PENDING", net: number, currencyCode: string, providerCreatedAt: Date | null, createdAt: Date) =>
      prisma.commerceOrder.create({
        data: { brandId, connectionId, provider: "SHOPIFY", externalOrderId: `${key}-o${n++}`, currencyCode, totalMinor: BigInt(net), netRevenueMinor: BigInt(net), financialStatus: status, providerCreatedAt, createdAt, attributionId: c?.id ?? null },
      });
    await order(brandA.id, connA.id, clicks.a, "PAID", 1000, "CAD", IN1, IN1);
    await order(brandA.id, connA.id, clicks.b, "PARTIALLY_REFUNDED", 500, "USD", FROM, FROM);
    await order(brandA.id, connA.id, clicks.c, "REFUNDED", 0, "CAD", IN1, IN1);
    await order(brandA.id, connA.id, clicks.d, "PAID", 700, "EUR", null, TO); // no store date: falls back to receipt date
    await order(brandA.id, connA.id, clicks.h, "PAID", 100, "CAD", BEFORE, IN1); // ingestion basis only
    await order(brandA.id, connA.id, null, "PAID", 300, "CAD", IN1, IN1); // not attributed
    await order(brandB.id, connB.id, clicks.g, "PAID", 900, "CAD", IN1, IN1);
    await order(brandA.id, connA.id, clicks.i, "PENDING", 900, "CAD", IN1, IN1);
    await order(brandA.id, connA.id, clicks.f, "PAID", 50, "CAD", AFTER, AFTER);
    await order(brandA.id, connA.id, clicks.k, "PAID", 0, "CAD", IN1, IN1); // paid but net zero

    const counts = async (scope: Parameters<typeof buildFunnelStageCounts>[0]["scope"], orderDateBasis: "provider" | "ingested" = "provider") =>
      Object.fromEntries((await buildFunnelStageCounts({ scope, from: FROM, to: TO, db: prisma, orderDateBasis })).map((s) => [s.key, s.count]));

    // ---- direct reads, formulated differently from the builder (fetch rows, filter in JS) ----
    const orderDate = (o: { providerCreatedAt: Date | null; createdAt: Date }, basis: "provider" | "ingested") => (basis === "provider" ? o.providerCreatedAt ?? o.createdAt : o.createdAt);
    const allOrders = await prisma.commerceOrder.findMany({ where: { externalOrderId: { startsWith: `${key}-o` } }, include: { attribution: true } });
    const positive = (o: { financialStatus: string | null; netRevenueMinor: bigint | null }) =>
      ["PAID", "PARTIALLY_PAID", "PARTIALLY_REFUNDED"].includes(o.financialStatus ?? "") && (o.netRevenueMinor ?? BigInt(0)) > BigInt(0);
    const events = await prisma.analyticsEvent.findMany({ where: { OR: [{ campaignId: { in: [a1.id, a2.id, b1.id] } }, { experienceId: { in: [e1.id, e2.id, e3.id] } }] }, include: { campaign: true } });
    const allUnlocks = await prisma.campaignUnlock.findMany({ where: { campaignId: { in: [a1.id, a2.id, b1.id] } } });
    const allClicks = await prisma.commerceClickAttribution.findMany({ where: { tokenHash: { startsWith: key } } });

    for (const basis of ["provider", "ingested"] as const) {
      for (const campaignId of [null, a1.id, a2.id]) {
        const got = await counts({ brandId: brandA.id, campaignId }, basis);
        const evs = (name: string) => events.filter((e) => e.name === name && e.campaign?.brandId === brandA.id && (!campaignId || e.campaignId === campaignId) && inPeriod(e.createdAt)).length;
        const orders = allOrders.filter((o) => o.brandId === brandA.id && o.attribution?.attributedBrandId === brandA.id && (!campaignId || o.attribution.entryCampaignId === campaignId) && inPeriod(orderDate(o, basis)));
        const label = `brand ${campaignId ?? "all"} ${basis}`;
        assert.equal(got.entry, evs("qr_scan"), label);
        assert.equal(got.unlock, allUnlocks.filter((u) => u.campaignId !== b1.id && (!campaignId || u.campaignId === campaignId) && inPeriod(u.createdAt)).length, label);
        assert.equal(got.lessonStart, evs("lesson_started"), label);
        assert.equal(got.lessonCompletion, null, `${label}: video-end events are never reported as brand completions`);
        assert.equal(got.qualification, null, label);
        assert.equal(got.merchantHandoff, allClicks.filter((c) => c.attributedBrandId === brandA.id && (!campaignId || c.entryCampaignId === campaignId) && inPeriod(c.createdAt)).length, label);
        assert.equal(got.attributedOrder, orders.length, label);
        assert.equal(got.attributedOrderNetPositive, orders.filter(positive).length, label);
      }
    }
    // Fixed expectations so the formulation above cannot agree with itself by accident.
    const whole = await counts({ brandId: brandA.id });
    assert.deepEqual(whole, { entry: 4 - 1 /* BEFORE */ - 1 /* AFTER */ + 1 /* a2 */, unlock: 3, lessonStart: 4, lessonCompletion: null, qualification: null, merchantHandoff: 7, attributedOrder: 6, attributedOrderNetPositive: 3 });
    const wholeIngested = await counts({ brandId: brandA.id }, "ingested");
    assert.equal(wholeIngested.attributedOrder, 7, "the order dated before the period by the store but received inside it counts on the ingestion basis only");
    // The other brand sees none of brand A's data.
    const other = await counts({ brandId: brandB.id });
    assert.equal(other.entry, 1);
    assert.equal(other.attributedOrder, 1);
    assert.equal(other.merchantHandoff, 2);

    // ---- creator ----
    for (const experienceId of [null, e1.id, e2.id]) {
      const ids = experienceId ? [experienceId] : [e1.id, e2.id];
      const got = await counts({ creatorProfileId: profileP.id, experienceId });
      const evs = (name: string) => events.filter((e) => e.name === name && ids.includes(e.experienceId ?? "") && e.userId !== creatorUserP.id && inPeriod(e.createdAt)).length;
      const lessonIds = [experienceId === e2.id ? null : l1.id, experienceId === e1.id ? null : l2.id].filter(Boolean) as string[];
      const prog = (await prisma.lessonProgress.findMany({ where: { lessonId: { in: lessonIds }, userId: { not: creatorUserP.id } } })).filter((p) => p.isCompleted);
      const quals = (await prisma.lessonQualification.findMany({ where: { lessonId: { in: lessonIds }, userId: { not: creatorUserP.id } } })).filter((q) => inPeriod(q.qualifiedAt));
      const orders = allOrders.filter((o) => o.attribution && o.attribution.creatorProfileId === profileP.id && ids.includes(o.attribution.experienceId) && inPeriod(orderDate(o, "provider")));
      const label = `creator ${experienceId ?? "all"}`;
      assert.equal(got.entry, evs("experience_view"), label);
      assert.equal(got.unlock, null, label);
      assert.equal(got.lessonStart, evs("lesson_started"), label);
      assert.equal(got.lessonCompletion, prog.filter((p) => inPeriod(p.completedAt)).length, label);
      assert.equal(got.qualification, quals.length, label);
      assert.equal(got.merchantHandoff, allClicks.filter((c) => ids.includes(c.experienceId) && inPeriod(c.createdAt)).length, label);
      assert.equal(got.attributedOrder, orders.length, label);
      assert.equal(got.attributedOrderNetPositive, orders.filter(positive).length, label);
    }
    const mine = await counts({ creatorProfileId: profileP.id });
    assert.deepEqual(mine, { entry: 3, unlock: null, lessonStart: 3, lessonCompletion: 2, qualification: 2, merchantHandoff: 8, attributedOrder: 6, attributedOrderNetPositive: 3 });
    const stages = await buildFunnelStageCounts({ scope: { creatorProfileId: profileP.id }, from: FROM, to: TO, db: prisma });
    assert.match(stages.find((s) => s.key === "lessonCompletion")!.note!, /2 earlier completions have no recorded date/);

    // ---- routes over the real database ----
    const brandCtx = async () => ({ userId: admin.id, selectionRequired: false, brands: [], membership: { id: "m", role: "ADMIN", brand: { id: brandA.id, name: "A", slug: "a" } } }) as never;
    const creatorCtx = async () => ({ userId: creatorUserP.id, creatorProfile: { id: profileP.id } }) as never;
    const get = (path: string, qs: string) => new NextRequest(`http://localhost${path}?${qs}`);
    const res = await brandFunnelGetImpl(get("/api/brand/analytics/funnel", RANGE), brandCtx);
    assert.equal(res.status, 200);
    assert.deepEqual(Object.fromEntries((await res.json()).data.stages.map((s: { key: string; count: number }) => [s.key, s.count])), whole);
    assert.equal((await brandFunnelGetImpl(get("/api/brand/analytics/funnel", `${RANGE}&campaignId=${b1.id}`), brandCtx)).status, 404);
    const cres = await creatorFunnelGetImpl(get("/api/creator/analytics/funnel", RANGE), creatorCtx);
    assert.equal(cres.status, 200);
    assert.deepEqual(Object.fromEntries((await cres.json()).data.stages.map((s: { key: string; count: number }) => [s.key, s.count])), mine);
    assert.equal((await creatorFunnelGetImpl(get("/api/creator/analytics/funnel", `${RANGE}&experienceId=${e3.id}`), creatorCtx)).status, 404);
  } finally {
    await prisma.commerceOrder.deleteMany({ where: { brandId: { in: [brandA.id, brandB.id] } } });
    await prisma.commerceClickAttribution.deleteMany({ where: { tokenHash: { startsWith: key } } });
    await prisma.analyticsEvent.deleteMany({ where: { OR: [{ campaignId: { in: [a1.id, a2.id, b1.id] } }, { experienceId: { in: [e1.id, e2.id, e3.id] } }] } });
    await prisma.lessonQualification.deleteMany({ where: { lessonId: { in: [l1.id, l2.id, l3.id] } } });
    await prisma.lessonProgress.deleteMany({ where: { lessonId: { in: [l1.id, l2.id, l3.id] } } });
    await prisma.campaignUnlock.deleteMany({ where: { campaignId: { in: [a1.id, a2.id, b1.id] } } });
    await prisma.commerceConnection.deleteMany({ where: { brandId: { in: [brandA.id, brandB.id] } } });
    await prisma.qRCode.deleteMany({ where: { id: qr.id } });
    await prisma.experience.deleteMany({ where: { id: { in: [e1.id, e2.id, e3.id] } } });
    await prisma.campaign.deleteMany({ where: { id: { in: [a1.id, a2.id, b1.id] } } });
    await prisma.creatorProfile.deleteMany({ where: { id: { in: [profileP.id, profileQ.id] } } });
    await prisma.brand.deleteMany({ where: { id: { in: [brandA.id, brandB.id] } } });
    await prisma.user.deleteMany({ where: { id: { in: [admin.id, creatorUserP.id, creatorUserQ.id, learner1.id, learner2.id, learner3.id] } } });
  }
});
