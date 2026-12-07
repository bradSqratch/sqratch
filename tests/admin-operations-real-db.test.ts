process.env.APP_ENCRYPTION_KEY ||= "dummy-encryption-key-at-least-32-chars-long";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { realDbTest } from "./helpers/real-db";

const { skipReason } = realDbTest("ADMIN_OPERATIONS_REAL_DB");
const MIN = 60_000;
const HOUR = 60 * MIN;

test("operations figures equal the fixture and direct counts, and reading writes nothing", { skip: skipReason }, async () => {
  const { default: prisma } = await import("../src/lib/prisma");
  const { getAdminOperationsReport } = await import("../src/lib/admin-operations");
  const { adminOperationsGetImpl } = await import("../src/app/api/admin/operations/route");
  const key = randomUUID().slice(0, 8);
  const now = new Date();
  const ago = (ms: number) => new Date(now.getTime() - ms);

  const denied = await adminOperationsGetImpl({ getContext: async () => null });
  assert.equal(denied.status, 403, "non-admin is refused before any query");

  const before = await getAdminOperationsReport(now);
  assert.deepEqual(before.unavailable, []);

  const users: string[] = [];
  const makeUser = async (tag: string) => {
    const user = await prisma.user.create({ data: { email: `${key}-${tag}@example.test` } });
    users.push(user.id);
    return user.id;
  };
  const brand = await prisma.brand.create({ data: { name: `Ops ${key}`, slug: `ops-${key}` } });
  const errored = await prisma.commerceConnection.create({ data: { brandId: brand.id, provider: "SHOPIFY", status: "ERROR", displayName: "S", externalAccountId: `${key}.myshopify.com`, isPrimary: true } });
  const stuck = await prisma.commerceConnection.create({ data: { brandId: brand.id, provider: "COMMERCE7", status: "CONNECTED", displayName: "C", externalAccountId: `${key}-c7` } });
  const healthy = await prisma.commerceConnection.create({ data: { brandId: brand.id, provider: "COMMERCE7", status: "CONNECTED", displayName: "H", externalAccountId: `${key}-c7h` } });
  const run = (connectionId: string, provider: "SHOPIFY" | "COMMERCE7", status: "RUNNING" | "SUCCEEDED", startedAt: Date) =>
    prisma.commerceProductSyncRun.create({ data: { connectionId, brandId: brand.id, provider, status, startedAt, finishedAt: status === "RUNNING" ? null : new Date(startedAt.getTime() + MIN) } });
  await run(errored.id, "SHOPIFY", "SUCCEEDED", ago(50 * HOUR));
  await run(errored.id, "SHOPIFY", "RUNNING", ago(3 * HOUR));
  await run(stuck.id, "COMMERCE7", "RUNNING", ago(2 * HOUR));
  await run(healthy.id, "COMMERCE7", "RUNNING", ago(2 * HOUR));
  await run(healthy.id, "COMMERCE7", "SUCCEEDED", ago(1 * HOUR));

  const email = (tag: string, data: Record<string, unknown>) =>
    makeUser(tag).then((userId) => prisma.emailQueue.create({ data: { userId, email: `${key}-${tag}@example.test`, template: "WELCOME", ...data } }));
  await email("p1", { createdAt: ago(5 * HOUR) });
  await email("p2", { createdAt: ago(1 * HOUR) });
  await email("p3", { createdAt: ago(9 * HOUR), attempts: 5 });
  await email("s1", { status: "SENDING", claimedAt: ago(40 * MIN), createdAt: ago(2 * HOUR) });
  await email("s2", { status: "SENDING", claimedAt: ago(2 * MIN), createdAt: ago(2 * HOUR) });
  await email("f1", { status: "FAILED", createdAt: ago(20 * HOUR) });

  const owner = await makeUser("owner");
  const offerFor = (provider: "SHOPIFY" | "COMMERCE7") => prisma.brandRewardOffer.create({ data: provider === "COMMERCE7"
    ? { brandId: brand.id, provider, connectionId: stuck.id, sourceExternalAccountId: `${key}-c7`, title: "Reward", pointsCost: 100, discountAmountCents: 500, currencyCode: "CAD", commerce7Config: { eligibilityMode: "ANYONE_WITH_CODE", discountEnabled: true }, maxTotalRedemptions: 25, maxRedemptionsPerUser: 1 }
    : { brandId: brand.id, provider, title: "Reward", pointsCost: 100, discountAmountCents: 500, currencyCode: "CAD" } });
  const shopifyOffer = await offerFor("SHOPIFY");
  const c7Offer = await offerFor("COMMERCE7");
  let n = 0;
  const claim = (offerId: string, provider: "SHOPIFY" | "COMMERCE7", data: Record<string, unknown>) =>
    prisma.commerceRewardRedemption.create({ data: { userId: owner, brandId: brand.id, offerId, provider, idempotencyKey: `${key}-r${n}`, code: `SQRA-${key}-${n++}`, pointsCost: 100, discountAmountCents: 500, externalAccountId: `${key}-acct`, status: "POINTS_DEBITED", ...(provider === "COMMERCE7" ? { connectionId: stuck.id, rewardConfigSnapshot: { eligibilityMode: "ANYONE_WITH_CODE" } } : {}), ...data } });
  await claim(shopifyOffer.id, "SHOPIFY", { createdAt: ago(2 * HOUR) });
  await claim(shopifyOffer.id, "SHOPIFY", { createdAt: ago(1 * MIN) });
  await claim(shopifyOffer.id, "SHOPIFY", { createdAt: ago(6 * HOUR), needsManualReview: true });
  await claim(c7Offer.id, "COMMERCE7", { createdAt: ago(4 * HOUR), provisioningState: "PROVISIONING" });
  await claim(c7Offer.id, "COMMERCE7", { createdAt: ago(8 * HOUR), provisioningState: "AWAITING_CUSTOMER" });
  await claim(c7Offer.id, "COMMERCE7", { createdAt: ago(30 * HOUR), reconcileAttempts: 20 });
  await claim(c7Offer.id, "COMMERCE7", { createdAt: ago(12 * HOUR), needsManualReview: true, provisioningState: "MANUAL_REVIEW" });
  await claim(c7Offer.id, "COMMERCE7", { createdAt: ago(40 * HOUR), status: "ISSUED" });

  await prisma.creatorRequest.create({ data: { userId: await makeUser("cr1"), createdAt: ago(72 * HOUR) } });
  await prisma.creatorRequest.create({ data: { userId: await makeUser("cr2"), status: "APPROVED", createdAt: ago(100 * HOUR) } });
  await prisma.brandRequest.create({ data: { userId: await makeUser("br1"), createdAt: ago(10 * HOUR) } });

  const asset = (suffix: string, data: Record<string, unknown>) =>
    prisma.stagedAsset.create({ data: { bucket: `b-${key}`, path: `${key}/${suffix}`, ownerUserId: owner, courseId: "course", ...data } });
  await asset("old", { createdAt: ago(30 * HOUR) });
  await asset("new", { createdAt: ago(1 * HOUR) });
  await asset("claimed", { status: "CLEANUP_CLAIMED", cleanupClaimedAt: ago(3 * HOUR), createdAt: ago(40 * HOUR) });
  await asset("exhausted", { status: "CLEANUP_CLAIMED", cleanupClaimedAt: ago(9 * HOUR), attempts: 10 });

  const fixtureIds = { emails: await prisma.emailQueue.findMany({ where: { userId: { in: users } }, orderBy: { id: "asc" } }) };
  const snapshot = async () =>
    JSON.stringify({
      emails: await prisma.emailQueue.findMany({ where: { userId: { in: users } }, orderBy: { id: "asc" } }, ),
      claims: await prisma.commerceRewardRedemption.findMany({ where: { brandId: brand.id }, orderBy: { code: "asc" } }, ),
      conns: await prisma.commerceConnection.findMany({ where: { brandId: brand.id }, orderBy: { id: "asc" } }),
      runs: await prisma.commerceProductSyncRun.findMany({ where: { brandId: brand.id }, orderBy: { id: "asc" } }),
      assets: await prisma.stagedAsset.findMany({ where: { bucket: `b-${key}` }, orderBy: { path: "asc" } }),
      reqs: [await prisma.creatorRequest.findMany({ where: { userId: { in: users } }, orderBy: { id: "asc" } }), await prisma.brandRequest.findMany({ where: { userId: { in: users } }, orderBy: { id: "asc" } })],
    }, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  assert.equal(fixtureIds.emails.length, 6);

  try {
    const rowsBefore = await snapshot();
    const after = await getAdminOperationsReport(now);
    assert.deepEqual(after.unavailable, []);
    assert.equal(await snapshot(), rowsBefore, "building the report changes no row");

    const delta = (a: { count: number }, b: { count: number }) => a.count - b.count;
    const oldestIsFixtureWhenFirst = (b: { count: number }, a: { oldestAgeMs: number | null }, ms: number) => {
      if (b.count === 0) assert.equal(a.oldestAgeMs, ms);
      else assert.ok((a.oldestAgeMs ?? 0) >= ms - 1);
    };

    const e = { b: before.welcomeEmails!, a: after.welcomeEmails! };
    assert.equal(delta(e.a.pending, e.b.pending), 2, "attempts-exhausted rows are not pending");
    oldestIsFixtureWhenFirst(e.b.pending, e.a.pending, 5 * HOUR);
    assert.equal(delta(e.a.staleSending, e.b.staleSending), 1, "only the claim older than 15 minutes is stuck");
    assert.equal(delta(e.a.failed, e.b.failed), 1);

    const r = { b: before.rewards!, a: after.rewards! };
    assert.equal(delta(r.a.shopifyReconciliation, r.b.shopifyReconciliation), 1, "a claim younger than 5 minutes is not yet overdue");
    assert.equal(delta(r.a.shopifyManualReview, r.b.shopifyManualReview), 1);
    assert.equal(delta(r.a.commerce7.outstanding, r.b.commerce7.outstanding), 2, "provisioning + awaiting customer; not exhausted, manual or issued");
    assert.equal(delta(r.a.commerce7.awaitingCustomerOrStore, r.b.commerce7.awaitingCustomerOrStore), 1);
    assert.equal(delta(r.a.commerce7.retriesExhausted, r.b.commerce7.retriesExhausted), 1);
    assert.equal(delta(r.a.commerce7.manualReview, r.b.commerce7.manualReview), 1);
    oldestIsFixtureWhenFirst(r.b.commerce7.retriesExhausted, r.a.commerce7.retriesExhausted, 30 * HOUR);

    assert.equal(delta(after.approvals!.creator, before.approvals!.creator), 1, "approved requests are not pending");
    assert.equal(delta(after.approvals!.brand, before.approvals!.brand), 1);
    oldestIsFixtureWhenFirst(before.approvals!.creator, after.approvals!.creator, 72 * HOUR);

    const s = { b: before.stagedAssets!, a: after.stagedAssets! };
    assert.equal(delta(s.a.stagedOverdue, s.b.stagedOverdue), 1, "a 1 hour old upload is inside the grace period");
    assert.equal(delta(s.a.cleanupClaimed, s.b.cleanupClaimed), 1);
    assert.equal(delta(s.a.cleanupExhausted, s.b.cleanupExhausted), 1);
    oldestIsFixtureWhenFirst(s.b.cleanupClaimed, s.a.cleanupClaimed, 3 * HOUR);

    // Unscoped direct counts agree with the reported totals.
    const direct = {
      pendingEmails: await prisma.emailQueue.count({ where: { template: "WELCOME", status: "PENDING", attempts: { lt: 5 } } }),
      pendingCreator: await prisma.creatorRequest.count({ where: { status: "PENDING" } }),
      pendingBrand: await prisma.brandRequest.count({ where: { status: "PENDING" } }),
      stagedOverdue: await prisma.stagedAsset.count({ where: { status: "STAGED", createdAt: { lt: new Date(now.getTime() - 24 * HOUR) } } }),
    };
    assert.equal(after.welcomeEmails!.pending.count, direct.pendingEmails);
    assert.equal(after.approvals!.creator.count, direct.pendingCreator);
    assert.equal(after.approvals!.brand.count, direct.pendingBrand);
    assert.equal(after.stagedAssets!.stagedOverdue.count, direct.stagedOverdue);

    const grouped = await prisma.commerceConnection.groupBy({ by: ["provider", "status"], _count: { _all: true } });
    const total = (provider: string, statuses: string[]) => grouped.filter((g) => g.provider === provider && statuses.includes(g.status)).reduce((sum, g) => sum + g._count._all, 0);
    const shopify = after.connections!.byProvider.find((row) => row.provider === "SHOPIFY")!;
    assert.equal(shopify.unhealthy, total("SHOPIFY", ["ERROR", "REQUIRES_RECONNECT"]));
    assert.equal(shopify.connected, total("SHOPIFY", ["CONNECTED"]));

    const listed = after.connections!.list.filter((row) => row.brandName === brand.name);
    const byId = new Map(listed.map((row) => [row.connectionId, row]));
    assert.ok(byId.has(errored.id), "errored connection is listed");
    assert.equal(byId.get(errored.id)!.didNotFinish, true);
    assert.ok(byId.get(errored.id)!.lastCompletedSyncAt, "last successful sync is shown");
    assert.ok(byId.has(stuck.id), "connected but never-finished sync is listed");
    assert.equal(byId.get(stuck.id)!.didNotFinish, true);
    assert.equal(byId.get(stuck.id)!.lastCompletedSyncAt, null);
    assert.ok(!byId.has(healthy.id), "a newer successful sync clears the stale run");
    assert.ok(after.connections!.list.length <= 20);

    const text = JSON.stringify(after);
    assert.ok(!text.includes("example.test"), "no email addresses in the report");
  } finally {
    await prisma.stagedAsset.deleteMany({ where: { bucket: `b-${key}` } });
    await prisma.commerceRewardRedemption.deleteMany({ where: { brandId: brand.id } });
    await prisma.brandRewardOffer.deleteMany({ where: { brandId: brand.id } });
    await prisma.commerceProductSyncRun.deleteMany({ where: { brandId: brand.id } });
    await prisma.commerceConnection.deleteMany({ where: { brandId: brand.id } });
    await prisma.brand.deleteMany({ where: { id: brand.id } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
  }
});

test("brand ingestion health is brand scoped, bounded to 200 recent orders, and exposes counts only", { skip: skipReason }, async () => {
  const { default: prisma } = await import("../src/lib/prisma");
  const { brandIngestionHealthGetImpl } = await import("../src/app/api/brand/commerce/ingestion-health/route");
  const key = randomUUID().slice(0, 8);
  const user = await prisma.user.create({ data: { email: `${key}@example.test`, role: "CREATOR" } });
  const creator = await prisma.creatorProfile.create({ data: { userId: user.id, displayName: "C" } });
  const experience = await prisma.experience.create({ data: { title: key, slug: key, creatorId: creator.id } });
  const mk = async (tag: string) => {
    const brand = await prisma.brand.create({ data: { name: `${key}-${tag}`, slug: `${key}-${tag}` } });
    const connection = await prisma.commerceConnection.create({ data: { brandId: brand.id, provider: "SHOPIFY", status: "CONNECTED", displayName: "S", externalAccountId: `${key}-${tag}.myshopify.com`, isPrimary: true } });
    return { brand, connection };
  };
  const a = await mk("a");
  const b = await mk("b");
  const c = await mk("c");
  const ctx = (brand: { id: string }) => async () => ({ userId: user.id, selectionRequired: false, brands: [], membership: { id: "m", role: "ADMIN", brand: { id: brand.id, name: "B", slug: key } } }) as never;
  const base = Date.now() - 10 * HOUR;
  let n = 0;
  const attribution = () => prisma.commerceClickAttribution.create({ data: { tokenHash: `${key}-h${n}`, tokenPrefix: `p${n++}`, attributedBrandId: a.brand.id, experienceId: experience.id, creatorProfileId: creator.id, destinationUrl: "https://shop.example.test/p", destinationHost: "shop.example.test", expiresAt: new Date(base + 86_400_000) } });
  const order = async (w: typeof a, lagMs: number | null, createdAt: Date, attributed = false) =>
    prisma.commerceOrder.create({ data: { connectionId: w.connection.id, brandId: w.brand.id, provider: "SHOPIFY", externalOrderId: `${key}-${n++}`, createdAt, providerCreatedAt: lagMs === null ? null : new Date(createdAt.getTime() - lagMs), ...(attributed ? { attributionId: (await attribution()).id } : {}) } });
  try {
    await order(a, 10_000, new Date(base + 1000), true);
    await order(a, 20_000, new Date(base + 2000), true);
    await order(a, 90_000, new Date(base + 3000));
    await order(a, null, new Date(base + 4000));
    await order(b, 99 * HOUR, new Date(base + 5000), false);

    const health = (await (await brandIngestionHealthGetImpl({ getContext: ctx(a.brand) })).json()).data.health;
    assert.deepEqual(health, { sampleSize: 4, lagSampleSize: 3, medianLagMs: 20_000, maxLagMs: 90_000, attributedOrders: 2 });
    const otherBrand = (await (await brandIngestionHealthGetImpl({ getContext: ctx(b.brand) })).json()).data.health;
    assert.equal(otherBrand.sampleSize, 1, "another brand's orders are never mixed in");
    assert.equal(otherBrand.maxLagMs, 99 * HOUR);
    assert.equal(otherBrand.attributedOrders, 0);

    // 205 orders: only the 200 most recently ingested count; the 5 oldest (huge lag) fall outside.
    await prisma.commerceOrder.createMany({
      data: Array.from({ length: 205 }, (_, i) => ({ connectionId: c.connection.id, brandId: c.brand.id, provider: "SHOPIFY" as const, externalOrderId: `${key}-c${i}`, createdAt: new Date(base + i * 1000), providerCreatedAt: new Date(base + i * 1000 - (i < 5 ? 50 * HOUR : 5000)) })),
    });
    const bounded = (await (await brandIngestionHealthGetImpl({ getContext: ctx(c.brand) })).json()).data.health;
    assert.equal(bounded.sampleSize, 200);
    assert.equal(bounded.maxLagMs, 5000);
    assert.equal(bounded.medianLagMs, 5000);

    const none = await prisma.brand.create({ data: { name: `${key}-none`, slug: `${key}-none` } });
    try {
      const empty = await (await brandIngestionHealthGetImpl({ getContext: ctx(none) })).json();
      assert.deepEqual(empty.data, { health: null }, "no connection reads as no data, not an error");
    } finally {
      await prisma.brand.deleteMany({ where: { id: none.id } });
    }
  } finally {
    const ids = [a.brand.id, b.brand.id, c.brand.id];
    await prisma.commerceOrder.deleteMany({ where: { brandId: { in: ids } } });
    await prisma.commerceClickAttribution.deleteMany({ where: { experienceId: experience.id } });
    await prisma.commerceConnection.deleteMany({ where: { brandId: { in: ids } } });
    await prisma.brand.deleteMany({ where: { id: { in: ids } } });
    await prisma.experience.deleteMany({ where: { id: experience.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
  }
});
