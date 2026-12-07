process.env.APP_ENCRYPTION_KEY ||= "dummy-encryption-key-at-least-32-chars-long";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const NOW = new Date("2026-11-20T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MIN = 60_000;
const HOUR = 60 * MIN;

type Row = Record<string, unknown>;
function model(count: number, oldest: Row | null) {
  return { count: async () => count, findFirst: async () => oldest, findMany: async () => [] as Row[] };
}

function fakeDb(overrides: Row = {}) {
  return {
    emailQueue: model(4, { createdAt: ago(3 * HOUR) }),
    commerceRewardRedemption: model(2, { createdAt: ago(90 * MIN) }),
    creatorRequest: model(5, { createdAt: ago(48 * HOUR) }),
    brandRequest: model(0, null),
    stagedAsset: model(7, { createdAt: ago(30 * HOUR), cleanupClaimedAt: ago(2 * HOUR) }),
    commerceConnection: {
      groupBy: async () => [
        { provider: "SHOPIFY", status: "CONNECTED", _count: { _all: 3 } },
        { provider: "SHOPIFY", status: "ERROR", _count: { _all: 1 } },
        { provider: "COMMERCE7", status: "REQUIRES_RECONNECT", _count: { _all: 2 } },
        { provider: "COMMERCE7", status: "DISCONNECTED", _count: { _all: 4 } },
        { provider: "COMMERCE7", status: "UNINSTALLED", _count: { _all: 1 } },
      ],
      findMany: async () => [
        { id: "c1", brandId: "b1", provider: "SHOPIFY", status: "ERROR", brand: { name: "Brand One" } },
      ],
    },
    commerceProductSyncRun: {
      findMany: async () => [] as Row[],
      findFirst: async (args: { where: Row }) =>
        args.where.status === "SUCCEEDED"
          ? { startedAt: ago(30 * HOUR), finishedAt: ago(30 * HOUR - MIN) }
          : { status: "RUNNING", startedAt: ago(2 * HOUR), finishedAt: null },
    },
    ...overrides,
  } as never;
}

test("report figures pass counts and oldest ages through with the injected clock", async () => {
  const { getAdminOperationsReport } = await import("../src/lib/admin-operations");
  const report = await getAdminOperationsReport(NOW, fakeDb());
  assert.equal(report.asOf, NOW);
  assert.deepEqual(report.unavailable, []);
  assert.equal(report.welcomeEmails!.pending.count, 4);
  assert.equal(report.welcomeEmails!.pending.oldestAgeMs, 3 * HOUR);
  assert.equal(report.approvals!.creator.count, 5);
  assert.equal(report.approvals!.creator.oldestAgeMs, 48 * HOUR);
  assert.equal(report.approvals!.brand.count, 0);
  assert.equal(report.approvals!.brand.oldestAt, null, "an empty queue has no oldest item");
  assert.equal(report.approvals!.brand.oldestAgeMs, null);
  assert.equal(report.stagedAssets!.stagedOverdue.oldestAgeMs, 30 * HOUR);
  assert.equal(report.stagedAssets!.cleanupClaimed.oldestAgeMs, 2 * HOUR, "claimed rows age from the claim time");
  assert.equal(report.rewards!.commerce7.outstanding.count, 2);
});

test("connection health groups statuses per provider and flags a latest attempt that never finished", async () => {
  const { getAdminOperationsReport } = await import("../src/lib/admin-operations");
  const { connections } = await getAdminOperationsReport(NOW, fakeDb());
  const shopify = connections!.byProvider.find((row) => row.provider === "SHOPIFY")!;
  const c7 = connections!.byProvider.find((row) => row.provider === "COMMERCE7")!;
  assert.deepEqual({ ...shopify }, { provider: "SHOPIFY", connected: 3, unhealthy: 1, disconnected: 0, pending: 0 });
  assert.deepEqual({ ...c7 }, { provider: "COMMERCE7", connected: 0, unhealthy: 2, disconnected: 5, pending: 0 });
  assert.equal(connections!.list.length, 1);
  const row = connections!.list[0];
  assert.equal(row.brandName, "Brand One");
  assert.equal(row.didNotFinish, true, "RUNNING for 2h is stale under the shared 30 minute rule");
  assert.equal(row.lastCompletedSyncAt!.getTime(), ago(30 * HOUR - MIN).getTime());
  assert.equal(connections!.staleSyncCount, 1);
});

test("the connection list is capped at 20 and reports truncation", async () => {
  const { getAdminOperationsReport, CONNECTION_LIST_LIMIT } = await import("../src/lib/admin-operations");
  const rows = Array.from({ length: 25 }, (_, i) => ({ id: `c${i}`, brandId: `b${i}`, provider: "SHOPIFY", status: "ERROR", brand: { name: `Brand ${i}` } }));
  const db = fakeDb({
    commerceConnection: { groupBy: async () => [], findMany: async () => rows },
  });
  const { connections } = await getAdminOperationsReport(NOW, db);
  assert.equal(CONNECTION_LIST_LIMIT, 20);
  assert.equal(connections!.list.length, 20);
  assert.equal(connections!.listTruncated, true);
});

test("a failing section is reported as unavailable and the others still load", async () => {
  const { getAdminOperationsReport } = await import("../src/lib/admin-operations");
  const broken = { count: async () => { throw new Error("boom"); }, findFirst: async () => null };
  const report = await getAdminOperationsReport(NOW, fakeDb({ emailQueue: broken }));
  assert.equal(report.welcomeEmails, null);
  assert.deepEqual(report.unavailable, ["welcomeEmails"]);
  assert.equal(report.approvals!.creator.count, 5);
});

test("report contains no personal-data fields", async () => {
  const { getAdminOperationsReport } = await import("../src/lib/admin-operations");
  const json = JSON.stringify(await getAdminOperationsReport(NOW, fakeDb()));
  for (const forbidden of ["email\":", "\"name\":", "userId", "customer", "phone"]) {
    assert.ok(!json.includes(forbidden), `report must not carry ${forbidden}`);
  }
});

test("ingestion summary: median, maximum and attribution counts over recent orders", async () => {
  const { summarizeIngestion } = await import("../src/lib/admin-operations");
  const order = (lagMs: number | null, attributed = false) => ({
    createdAt: NOW,
    providerCreatedAt: lagMs === null ? null : new Date(NOW.getTime() - lagMs),
    attributionId: attributed ? "a" : null,
  });
  const odd = summarizeIngestion([order(1000, true), order(5000), order(3000, true)]);
  assert.deepEqual({ ...odd }, { sampleSize: 3, lagSampleSize: 3, medianLagMs: 3000, maxLagMs: 5000, attributedOrders: 2 });
  const even = summarizeIngestion([order(1000), order(2000), order(4000), order(9000)]);
  assert.equal(even.medianLagMs, 3000);
  assert.equal(even.maxLagMs, 9000);
  const noDates = summarizeIngestion([order(null, true), order(null)]);
  assert.equal(noDates.lagSampleSize, 0);
  assert.equal(noDates.medianLagMs, null);
  assert.equal(noDates.maxLagMs, null);
  assert.equal(noDates.attributedOrders, 1);
  assert.equal(summarizeIngestion([order(-5000)]).maxLagMs, 0, "clock skew never yields negative lag");
  assert.equal(summarizeIngestion([]).sampleSize, 0);
});

test("brand ingestion query is brand and connection scoped and bounded to 200 recent orders", async () => {
  const { getBrandIngestionHealth } = await import("../src/lib/admin-operations");
  let args: Row = {};
  const health = await getBrandIngestionHealth("brand-a", "conn-a", {
    commerceOrder: { findMany: (async (a: Row) => { args = a; return []; }) as never },
  });
  assert.equal(health.sampleSize, 0);
  assert.deepEqual(args.where, { brandId: "brand-a", connectionId: "conn-a" });
  assert.equal(args.take, 200);
  assert.deepEqual(args.select, { createdAt: true, providerCreatedAt: true, attributionId: true });
});

test("GET /api/admin/operations rejects non-admins before touching any data", async () => {
  const { adminOperationsGetImpl } = await import("../src/app/api/admin/operations/route");
  let reads = 0;
  const response = await adminOperationsGetImpl({
    getContext: async () => null,
    getReport: async () => { reads += 1; throw new Error("must not run"); },
  });
  assert.equal(response.status, 403);
  assert.equal(reads, 0);
  const ok = await adminOperationsGetImpl({
    getContext: async () => ({ userId: "u", role: "ADMIN" }),
    getReport: async (now) => ({ asOf: now, welcomeEmails: null, rewards: null, connections: null, approvals: null, stagedAssets: null, unavailable: [] }),
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "no-store");
});

test("brand ingestion route authorizes by brand context and never reads a client brand id", async () => {
  const { brandIngestionHealthGetImpl } = await import("../src/app/api/brand/commerce/ingestion-health/route");
  const denied = await brandIngestionHealthGetImpl({
    getContext: async () => null,
    getConnection: async () => { throw new Error("must not run"); },
  });
  assert.ok(denied.status === 401 || denied.status === 403);
  const seen: string[] = [];
  const ctx = async () => ({ userId: "u", selectionRequired: false, brands: [], membership: { id: "m", role: "ADMIN", brand: { id: "brand-a", name: "A", slug: "a" } } }) as never;
  const ok = await brandIngestionHealthGetImpl({
    getContext: ctx,
    getConnection: async (brandId) => { seen.push(brandId); return { id: "conn-a" }; },
    getHealth: async (brandId, connectionId) => { seen.push(brandId, connectionId); return { sampleSize: 1, lagSampleSize: 1, medianLagMs: 5, maxLagMs: 5, attributedOrders: 0 }; },
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(seen, ["brand-a", "brand-a", "conn-a"]);
  const none = await brandIngestionHealthGetImpl({ getContext: ctx, getConnection: async () => null });
  assert.deepEqual((await none.json()).data, { health: null });
});

test("P40 files are read-only by source contract", () => {
  const files = [
    "src/lib/admin-operations.ts",
    "src/app/api/admin/operations/route.ts",
    "src/app/api/brand/commerce/ingestion-health/route.ts",
    "src/app/(withSidebar)/dashboard/admin/operations/page.tsx",
  ];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/, `${file} must not write`);
    assert.doesNotMatch(source, /\$executeRaw|\$queryRaw|\$transaction|FOR UPDATE/i, `${file} must not use raw SQL or transactions`);
  }
  const page = readFileSync(files[3], "utf8");
  assert.doesNotMatch(page, /method:\s*["'](POST|PUT|PATCH|DELETE)/);
  assert.doesNotMatch(readFileSync(files[1], "utf8"), /export async function (POST|PUT|PATCH|DELETE)/);
  assert.doesNotMatch(readFileSync(files[2], "utf8"), /export async function (POST|PUT|PATCH|DELETE)/);
});
