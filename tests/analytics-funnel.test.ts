/**
 * P41 funnel stage counts, L1. An in-memory `db` evaluates the Prisma `where`
 * clauses the builder sends against canonical synthetic rows; each expected
 * figure is computed by an INDEPENDENT plain-JS predicate over the same rows.
 * The real-database test (analytics-funnel-real-db.test.ts) checks that the
 * evaluator and Postgres agree.
 */
process.env.APP_ENCRYPTION_KEY ||= "dummy-encryption-key-at-least-32-chars-long";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import {
  buildFunnelStageCounts,
  FUNNEL_CAPTION,
  FunnelScopeNotFoundError,
  parseFunnelStages,
  type FunnelDb,
} from "../src/lib/analytics-funnel";
import { buildConversionAnalytics } from "../src/lib/commerce/order-analytics";
import { brandFunnelGetImpl } from "../src/app/api/brand/analytics/funnel/route";
import { creatorFunnelGetImpl } from "../src/app/api/creator/analytics/funnel/route";

type Row = Record<string, unknown>;

/** Minimal Prisma `where` evaluator: only the operators the builder uses. */
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return (cond as Row[]).some((c) => matches(row, c));
    if (key === "AND") return (cond as Row[]).every((c) => matches(row, c));
    if (key === "is") return row !== null && matches(row, cond as Row);
    const value = row?.[key];
    if (cond === null) return value === null || value === undefined;
    if (cond instanceof Date || typeof cond !== "object") return value === cond;
    const ops = cond as Row;
    if (["in", "gte", "lte", "gt", "not", "equals"].some((op) => op in ops)) {
      if ("in" in ops && !(ops.in as unknown[]).includes(value)) return false;
      if ("gte" in ops && !(value != null && (value as Date) >= (ops.gte as Date))) return false;
      if ("lte" in ops && !(value != null && (value as Date) <= (ops.lte as Date))) return false;
      if ("gt" in ops && !(value != null && (value as bigint) > (ops.gt as bigint))) return false;
      if ("not" in ops && value === ops.not) return false;
      return true;
    }
    return value != null && matches(value as Row, ops); // relation
  });
}

function table(rows: Row[]) {
  return { count: async ({ where }: { where: Row }) => rows.filter((r) => matches(r, where)).length };
}

const D = (iso: string) => new Date(iso);
const FROM = D("2026-03-10T00:00:00.000Z");
const TO = D("2026-03-12T23:59:59.999Z");
const IN1 = D("2026-03-11T12:00:00.000Z");
const BEFORE = new Date(FROM.getTime() - 1);
const AFTER = new Date(TO.getTime() + 1);

const ev = (name: string, createdAt: Date, extra: Row): Row => ({ name, createdAt, userId: null, ...extra });

// Brand 1 owns C1 and C2; brand 2 owns C3. Creator P1 (user U1) owns E1, E2; P2 owns E3.
const events: Row[] = [
  ev("qr_scan", FROM, { campaignId: "C1", campaign: { brandId: "B1" } }),
  ev("qr_scan", TO, { campaignId: "C1", campaign: { brandId: "B1" } }),
  ev("qr_scan", BEFORE, { campaignId: "C1", campaign: { brandId: "B1" } }),
  ev("qr_scan", AFTER, { campaignId: "C1", campaign: { brandId: "B1" } }),
  ev("qr_scan", IN1, { campaignId: "C2", campaign: { brandId: "B1" } }),
  ev("qr_scan", IN1, { campaignId: "C3", campaign: { brandId: "B2" } }),
  ev("qr_scan", IN1, { campaignId: "C3", campaign: { brandId: "B2" } }),
  ev("lesson_started", IN1, { campaignId: "C1", campaign: { brandId: "B1" }, experienceId: "E1", userId: "U9" }),
  ev("lesson_started", IN1, { campaignId: "C1", campaign: { brandId: "B1" }, experienceId: "E1" }),
  ev("lesson_started", BEFORE, { campaignId: "C1", campaign: { brandId: "B1" }, experienceId: "E1" }),
  ev("lesson_started", IN1, { campaignId: "C2", campaign: { brandId: "B1" }, experienceId: "E2" }),
  ev("lesson_started", IN1, { campaignId: "C3", campaign: { brandId: "B2" }, experienceId: "E3" }),
  ev("lesson_started", IN1, { campaignId: "C1", campaign: { brandId: "B1" }, experienceId: "E1", userId: "U1" }),
  ev("lesson_completed", IN1, { campaignId: "C1", campaign: { brandId: "B1" }, experienceId: "E1" }),
  ev("lesson_completed", IN1, { campaignId: "C3", campaign: { brandId: "B2" }, experienceId: "E3" }),
  ev("experience_view", IN1, { campaignId: "C1", campaign: { brandId: "B1" }, experienceId: "E1" }),
  ev("experience_view", IN1, { campaignId: "C1", campaign: { brandId: "B1" }, experienceId: "E1", userId: "U1" }),
  ev("experience_view", IN1, { experienceId: "E1", userId: "U9" }),
  ev("experience_view", AFTER, { experienceId: "E1" }),
  ev("experience_view", IN1, { experienceId: "E2" }),
  ev("experience_view", IN1, { experienceId: "E3" }),
];
const unlocks: Row[] = [
  { createdAt: IN1, campaignId: "C1", campaign: { brandId: "B1" } },
  { createdAt: FROM, campaignId: "C1", campaign: { brandId: "B1" } },
  { createdAt: BEFORE, campaignId: "C1", campaign: { brandId: "B1" } },
  { createdAt: IN1, campaignId: "C2", campaign: { brandId: "B1" } },
  { createdAt: IN1, campaignId: "C3", campaign: { brandId: "B2" } },
];
const lessonOf = (experienceId: string) => ({ course: { experienceId } });
const progress: Row[] = [
  { isCompleted: true, completedAt: IN1, userId: "U9", lesson: lessonOf("E1") },
  { isCompleted: true, completedAt: TO, userId: null, lesson: lessonOf("E1") },
  { isCompleted: true, completedAt: null, userId: "U9", lesson: lessonOf("E1") },
  { isCompleted: true, completedAt: null, userId: "U8", lesson: lessonOf("E2") },
  { isCompleted: true, completedAt: AFTER, userId: "U9", lesson: lessonOf("E1") },
  { isCompleted: true, completedAt: IN1, userId: "U1", lesson: lessonOf("E1") },
  { isCompleted: true, completedAt: IN1, userId: "U7", lesson: lessonOf("E3") },
  { isCompleted: false, completedAt: null, userId: "U7", lesson: lessonOf("E1") },
];
const qualifications: Row[] = [
  { qualifiedAt: IN1, userId: "U9", lesson: lessonOf("E1") },
  { qualifiedAt: FROM, userId: "U8", lesson: lessonOf("E2") },
  { qualifiedAt: BEFORE, userId: "U9", lesson: lessonOf("E1") },
  { qualifiedAt: IN1, userId: "U1", lesson: lessonOf("E1") },
  { qualifiedAt: IN1, userId: "U7", lesson: lessonOf("E3") },
];
const clicks: Row[] = [
  { createdAt: IN1, attributedBrandId: "B1", entryCampaignId: "C1", experienceId: "E1" },
  { createdAt: TO, attributedBrandId: "B1", entryCampaignId: "C1", experienceId: "E1" },
  { createdAt: IN1, attributedBrandId: "B1", entryCampaignId: "C2", experienceId: "E2" },
  { createdAt: IN1, attributedBrandId: "B1", entryCampaignId: null, experienceId: "E1" },
  { createdAt: IN1, attributedBrandId: "B2", entryCampaignId: "C1", experienceId: "E1" },
  { createdAt: AFTER, attributedBrandId: "B1", entryCampaignId: "C1", experienceId: "E1" },
  { createdAt: IN1, attributedBrandId: "B2", entryCampaignId: "C3", experienceId: "E3" },
];
const attr = (brand: string, entry: string, creator: string, exp: string) => ({
  attributedBrandId: brand, entryCampaignId: entry, creatorProfileId: creator, experienceId: exp,
});
const order = (o: Row): Row => ({ providerCreatedAt: null, createdAt: IN1, totalRefundedMinor: BigInt(0), ...o });
const orders: Row[] = [
  order({ brandId: "B1", providerCreatedAt: IN1, financialStatus: "PAID", netRevenueMinor: BigInt(1000), currencyCode: "CAD", attribution: attr("B1", "C1", "P1", "E1") }),
  order({ brandId: "B1", providerCreatedAt: FROM, financialStatus: "PARTIALLY_REFUNDED", netRevenueMinor: BigInt(500), currencyCode: "USD", attribution: attr("B1", "C1", "P1", "E1") }),
  order({ brandId: "B1", providerCreatedAt: IN1, financialStatus: "REFUNDED", netRevenueMinor: BigInt(0), currencyCode: "CAD", attribution: attr("B1", "C2", "P1", "E2") }),
  order({ brandId: "B1", providerCreatedAt: null, createdAt: TO, financialStatus: "PAID", netRevenueMinor: BigInt(700), currencyCode: "EUR", attribution: attr("B1", "C1", "P1", "E1") }),
  order({ brandId: "B1", providerCreatedAt: BEFORE, createdAt: IN1, financialStatus: "PAID", netRevenueMinor: BigInt(100), currencyCode: "CAD", attribution: attr("B1", "C1", "P1", "E1") }),
  order({ brandId: "B1", providerCreatedAt: IN1, financialStatus: "PAID", netRevenueMinor: BigInt(300), currencyCode: "CAD", attribution: null }),
  order({ brandId: "B2", providerCreatedAt: IN1, financialStatus: "PAID", netRevenueMinor: BigInt(900), currencyCode: "CAD", attribution: attr("B2", "C3", "P2", "E3") }),
  order({ brandId: "B1", providerCreatedAt: IN1, financialStatus: "PENDING", netRevenueMinor: BigInt(900), currencyCode: "CAD", attribution: attr("B1", "C1", "P1", "E1") }),
  order({ brandId: "B1", providerCreatedAt: AFTER, createdAt: AFTER, financialStatus: "PAID", netRevenueMinor: BigInt(50), currencyCode: "CAD", attribution: attr("B1", "C1", "P1", "E1") }),
];

const fakeDb = {
  analyticsEvent: table(events),
  campaignUnlock: table(unlocks),
  lessonProgress: table(progress),
  lessonQualification: table(qualifications),
  commerceClickAttribution: table(clicks),
  commerceOrder: table(orders),
  campaign: {
    findFirst: async ({ where }: { where: Row }) =>
      [{ id: "C1", brandId: "B1" }, { id: "C2", brandId: "B1" }, { id: "C3", brandId: "B2" }].find((c) => matches(c, where)) ?? null,
  },
  experience: {
    findMany: async ({ where }: { where: Row }) =>
      [{ id: "E1", creatorId: "P1" }, { id: "E2", creatorId: "P1" }, { id: "E3", creatorId: "P2" }].filter((e) => matches(e, where)),
  },
  creatorProfile: {
    findUnique: async ({ where }: { where: { id: string } }) =>
      ({ P1: { userId: "U1" }, P2: { userId: "U2" } } as Record<string, { userId: string }>)[where.id] ?? null,
  },
} as unknown as FunnelDb;

const FORBIDDEN_KEY = /rate|ratio|percent|pct|conversion|minor|revenue|amount|currency|price|total|email|name/i;
const walk = (value: unknown, path: string[] = []): string[] => {
  if (Array.isArray(value)) return value.flatMap((v, i) => walk(v, [...path, String(i)]));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => [...(FORBIDDEN_KEY.test(k) ? [[...path, k].join(".")] : []), ...walk(v, [...path, k])]);
  }
  return [];
};


const byKey = (stages: Awaited<ReturnType<typeof buildFunnelStageCounts>>) =>
  Object.fromEntries(stages.map((s) => [s.key, s.count]));
const inPeriod = (d: Date) => d >= FROM && d <= TO;
const KEYS = ["entry", "unlock", "lessonStart", "lessonCompletion", "qualification", "merchantHandoff", "attributedOrder", "attributedOrderNetPositive"];
const POSITIVE = ["PAID", "PARTIALLY_PAID", "PARTIALLY_REFUNDED"];
const orderDate = (o: Row, basis: "provider" | "ingested") =>
  (basis === "provider" && o.providerCreatedAt ? o.providerCreatedAt : o.createdAt) as Date;
const brandOrders = (basis: "provider" | "ingested", campaign?: string) =>
  orders.filter((o) => {
    const a = o.attribution as Row | null;
    return o.brandId === "B1" && a && a.attributedBrandId === "B1" && (!campaign || a.entryCampaignId === campaign) && inPeriod(orderDate(o, basis));
  });

describe("brand funnel stage counts", () => {
  test("stages are in order and each equals a direct count for the same period and basis", async () => {
    const stages = await buildFunnelStageCounts({ scope: { brandId: "B1" }, from: FROM, to: TO, db: fakeDb });
    assert.deepEqual(stages.map((s) => s.key), KEYS);
    const c = byKey(stages);
    const own = (name: string, campaign?: string) =>
      events.filter((e) => e.name === name && ["B1"].includes((e.campaign as Row).brandId as string) && (!campaign || e.campaignId === campaign) && inPeriod(e.createdAt as Date)).length;
    assert.equal(c.entry, own("qr_scan"));
    assert.equal(c.entry, 3, "boundary instants included, one ms outside excluded, other brand excluded");
    assert.equal(c.unlock, unlocks.filter((u) => (u.campaign as Row).brandId === "B1" && inPeriod(u.createdAt as Date)).length);
    assert.equal(c.lessonStart, own("lesson_started"));
    assert.equal(c.lessonCompletion, null, "player video-end events are not credited completions and no first-credit campaign is stored: null, never an event count");
    assert.equal(c.qualification, null, "not attributable to a campaign: null, never a fabricated zero");
    assert.equal(c.merchantHandoff, clicks.filter((k) => k.attributedBrandId === "B1" && inPeriod(k.createdAt as Date)).length);
    const direct = brandOrders("provider");
    assert.equal(c.attributedOrder, direct.length);
    assert.equal(c.attributedOrderNetPositive, direct.filter((o) => POSITIVE.includes(o.financialStatus as string) && (o.netRevenueMinor as bigint) > BigInt(0)).length);
  });

  test("the positive-net stage equals the conversions report's own figure for the same orders", async () => {
    const stages = await buildFunnelStageCounts({ scope: { brandId: "B1" }, from: FROM, to: TO, db: fakeDb });
    const report = buildConversionAnalytics(
      brandOrders("provider").map((o) => ({
        provider: "SHOPIFY" as const,
        financialStatus: o.financialStatus as never,
        currencyCode: o.currencyCode as string,
        totalMinor: o.netRevenueMinor as bigint,
        totalRefundedMinor: BigInt(0),
        netRevenueMinor: o.netRevenueMinor as bigint,
        attribution: { entryCampaignId: null, productCampaignId: null, experienceId: "E1", creatorProfileId: null, lessonId: null, connectedProductId: null },
        lineItems: [],
      })),
    );
    assert.equal(byKey(stages).attributedOrderNetPositive, report.currentlyNetPositivePaidOrders);
    assert.equal(byKey(stages).attributedOrder, report.attributedOrders);
  });

  test("the order stages follow the requested date basis; the ingestion basis counts the late-dated order", async () => {
    const provider = byKey(await buildFunnelStageCounts({ scope: { brandId: "B1" }, from: FROM, to: TO, db: fakeDb, orderDateBasis: "provider" }));
    const ingested = byKey(await buildFunnelStageCounts({ scope: { brandId: "B1" }, from: FROM, to: TO, db: fakeDb, orderDateBasis: "ingested" }));
    assert.equal(provider.attributedOrder, brandOrders("provider").length);
    assert.equal(ingested.attributedOrder, brandOrders("ingested").length);
    assert.equal((ingested.attributedOrder as number) - (provider.attributedOrder as number), 1);
    const stages = await buildFunnelStageCounts({ scope: { brandId: "B1" }, from: FROM, to: TO, db: fakeDb, orderDateBasis: "ingested" });
    assert.match(stages.find((s) => s.key === "attributedOrder")!.basis, /createdAt/);
  });

  test("a campaign narrows every stage to that campaign; another brand's data is excluded", async () => {
    const c = byKey(await buildFunnelStageCounts({ scope: { brandId: "B1", campaignId: "C1" }, from: FROM, to: TO, db: fakeDb }));
    assert.equal(c.entry, 2);
    assert.equal(c.unlock, 2);
    assert.equal(c.lessonStart, events.filter((e) => e.name === "lesson_started" && e.campaignId === "C1" && inPeriod(e.createdAt as Date)).length);
    // The B2 click that entered through C1 is not brand 1's merchant handoff.
    assert.equal(c.merchantHandoff, clicks.filter((k) => k.attributedBrandId === "B1" && k.entryCampaignId === "C1" && inPeriod(k.createdAt as Date)).length);
    assert.equal(c.merchantHandoff, 2);
    assert.equal(c.attributedOrder, brandOrders("provider", "C1").length);
  });

  test("a campaign of another brand, or an unknown one, fails closed", async () => {
    for (const campaignId of ["C3", "nope"]) {
      await assert.rejects(
        buildFunnelStageCounts({ scope: { brandId: "B1", campaignId }, from: FROM, to: TO, db: fakeDb }),
        FunnelScopeNotFoundError,
      );
    }
  });
});

describe("creator funnel stage counts", () => {
  test("each stage equals a direct count; the creator's own activity and other creators are excluded", async () => {
    const stages = await buildFunnelStageCounts({ scope: { creatorProfileId: "P1" }, from: FROM, to: TO, db: fakeDb });
    assert.deepEqual(stages.map((s) => s.key), KEYS);
    const c = byKey(stages);
    const mine = ["E1", "E2"];
    const ev2 = (name: string) => events.filter((e) => e.name === name && mine.includes(e.experienceId as string) && e.userId !== "U1" && inPeriod(e.createdAt as Date)).length;
    assert.equal(c.entry, ev2("experience_view"));
    assert.equal(c.entry, 3);
    assert.equal(c.unlock, null, "an unlock belongs to a campaign, not an experience");
    assert.equal(c.lessonStart, ev2("lesson_started"));
    assert.equal(c.lessonCompletion, progress.filter((p) => p.isCompleted && p.completedAt && inPeriod(p.completedAt as Date) && mine.includes(((p.lesson as Row).course as Row).experienceId as string) && p.userId !== "U1").length);
    assert.equal(c.lessonCompletion, 2);
    assert.equal(c.qualification, qualifications.filter((q) => inPeriod(q.qualifiedAt as Date) && mine.includes(((q.lesson as Row).course as Row).experienceId as string) && q.userId !== "U1").length);
    assert.equal(c.merchantHandoff, clicks.filter((k) => mine.includes(k.experienceId as string) && inPeriod(k.createdAt as Date)).length);
    const direct = orders.filter((o) => {
      const a = o.attribution as Row | null;
      return a && a.creatorProfileId === "P1" && mine.includes(a.experienceId as string) && inPeriod(orderDate(o, "provider"));
    });
    assert.equal(c.attributedOrder, direct.length);
    assert.equal(c.attributedOrderNetPositive, direct.filter((o) => POSITIVE.includes(o.financialStatus as string) && (o.netRevenueMinor as bigint) > BigInt(0)).length);
  });

  test("completions with no recorded date are not counted in a period, and the note says how many", async () => {
    const stages = await buildFunnelStageCounts({ scope: { creatorProfileId: "P1" }, from: FROM, to: TO, db: fakeDb });
    const completion = stages.find((s) => s.key === "lessonCompletion")!;
    const undated = progress.filter((p) => p.isCompleted && p.completedAt === null && p.userId !== "U1" && ["E1", "E2"].includes(((p.lesson as Row).course as Row).experienceId as string)).length;
    assert.equal(undated, 2);
    assert.match(completion.note ?? "", new RegExp(`${undated} earlier completions have no recorded date`));
    // Widening the period never makes an undated completion appear.
    const wide = await buildFunnelStageCounts({ scope: { creatorProfileId: "P1" }, from: D("2000-01-01T00:00:00Z"), to: D("2100-01-01T00:00:00Z"), db: fakeDb });
    assert.equal(byKey(wide).lessonCompletion, 3);
  });

  test("one experience narrows the counts; another creator's experience fails closed", async () => {
    const e2 = byKey(await buildFunnelStageCounts({ scope: { creatorProfileId: "P1", experienceId: "E2" }, from: FROM, to: TO, db: fakeDb }));
    assert.equal(e2.entry, 1);
    assert.equal(e2.merchantHandoff, 1);
    assert.equal(e2.attributedOrder, 1);
    for (const experienceId of ["E3", "nope"]) {
      await assert.rejects(
        buildFunnelStageCounts({ scope: { creatorProfileId: "P1", experienceId }, from: FROM, to: TO, db: fakeDb }),
        FunnelScopeNotFoundError,
      );
    }
  });
});

describe("no ratios, no money, no mixed currencies", () => {
  for (const scope of [{ brandId: "B1" }, { creatorProfileId: "P1" }] as const) {
    test(`stage objects carry only key, label, count, unit, basis, note (${Object.keys(scope)[0]})`, async () => {
      const stages = await buildFunnelStageCounts({ scope, from: FROM, to: TO, db: fakeDb });
      for (const stage of stages) {
        assert.ok(Object.keys(stage).every((k) => ["key", "label", "count", "unit", "basis", "note"].includes(k)), JSON.stringify(stage));
        assert.ok(stage.count === null || Number.isInteger(stage.count));
        assert.ok(["events", "unlocks", "learners", "orders", "completions"].includes(stage.unit));
        assert.match(stage.basis, /UTC/);
        assert.doesNotMatch(`${stage.label} ${stage.note ?? ""}`, /%|percent|\brate\b|ratio/i);
      }
      assert.deepEqual(walk(stages), []);
    });
  }

  test("orders in three currencies are counted as orders; no money or currency reaches the response", async () => {
    const stages = await buildFunnelStageCounts({ scope: { brandId: "B1" }, from: FROM, to: TO, db: fakeDb });
    const currencies = new Set(brandOrders("provider").map((o) => o.currencyCode));
    assert.ok(currencies.size >= 3, "fixture really spans several currencies");
    assert.equal(byKey(stages).attributedOrder, brandOrders("provider").length);
    assert.doesNotMatch(JSON.stringify(stages), /CAD|USD|EUR|\b1000\b/);
  });
});

describe("routes", () => {
  const brandCtx = async () => ({ membership: { brand: { id: "B1" } } }) as never;
  const creatorCtx = async () => ({ userId: "U1", creatorProfile: { id: "P1" } }) as never;
  const url = (path: string, qs: string) => new NextRequest(`http://localhost${path}?${qs}`);
  const RANGE = "dateFrom=2026-03-10&dateTo=2026-03-12";

  test("brand route answers 200 with the UTC period, and 404 for another brand's campaign", async () => {
    const ok = await brandFunnelGetImpl(url("/api/brand/analytics/funnel", RANGE), brandCtx, fakeDb);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.data.range.start, FROM.toISOString());
    assert.equal(body.data.range.end, TO.toISOString());
    assert.deepEqual(body.data.stages.map((s: { key: string }) => s.key), KEYS);
    assert.equal(body.data.stages[0].count, 3);
    assert.deepEqual(walk(body.data.stages), []);

    for (const id of ["C3", "nope"]) {
      const res = await brandFunnelGetImpl(url("/api/brand/analytics/funnel", `${RANGE}&campaignId=${id}`), brandCtx, fakeDb);
      assert.equal(res.status, 404);
    }
    const mine = await brandFunnelGetImpl(url("/api/brand/analytics/funnel", `${RANGE}&campaignId=C1`), brandCtx, fakeDb);
    assert.equal((await mine.json()).data.meta.appliedFilters.campaignId, "C1");
  });

  test("brand route rejects a bad range or basis with 400, and a missing brand context with its own status", async () => {
    for (const qs of ["dateFrom=2026-13-40", "dateFrom=2026-03-12&dateTo=2026-03-10", `${RANGE}&dateBasis=bogus`]) {
      assert.equal((await brandFunnelGetImpl(url("/api/brand/analytics/funnel", qs), brandCtx, fakeDb)).status, 400, qs);
    }
    const none = await brandFunnelGetImpl(url("/api/brand/analytics/funnel", RANGE), (async () => null) as never, fakeDb);
    assert.ok([401, 403].includes(none.status));
  });

  test("creator route answers 200, and 404 for another creator's experience", async () => {
    const ok = await creatorFunnelGetImpl(url("/api/creator/analytics/funnel", RANGE), creatorCtx, fakeDb);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.data.stages.find((s: { key: string }) => s.key === "entry").count, 3);
    assert.deepEqual(walk(body.data.stages), []);
    for (const id of ["E3", "nope"]) {
      const res = await creatorFunnelGetImpl(url("/api/creator/analytics/funnel", `${RANGE}&experienceId=${id}`), creatorCtx, fakeDb);
      assert.equal(res.status, 404);
    }
    assert.equal((await creatorFunnelGetImpl(url("/api/creator/analytics/funnel", "dateTo=junk"), creatorCtx, fakeDb)).status, 400);
    assert.equal((await creatorFunnelGetImpl(url("/api/creator/analytics/funnel", RANGE), (async () => null) as never, fakeDb)).status, 403);
  });

  test("a database failure is a 500 with no detail", async () => {
    const broken = { ...fakeDb, analyticsEvent: { count: async () => { throw new Error("secret detail"); } } } as unknown as FunnelDb;
    const res = await brandFunnelGetImpl(url("/api/brand/analytics/funnel", RANGE), brandCtx, broken);
    assert.equal(res.status, 500);
    assert.doesNotMatch(JSON.stringify(await res.json()), /secret/);
  });
});

describe("component", () => {
  const source = readFileSync("src/components/analytics/funnel-stage-counts.tsx", "utf8");

  test("shows the exact caption and never any percentage, rate or ratio wording", async () => {
    assert.equal(FUNNEL_CAPTION, "Stage counts for the period. These are not conversion rates.");
    (globalThis as { React?: unknown }).React = React; // the test transform uses the classic JSX runtime
    const { FunnelStageCounts } = await import("../src/components/analytics/funnel-stage-counts");
    const html = renderToStaticMarkup(createElement(FunnelStageCounts, { endpoint: "/x", filters: {} }));
    assert.match(html, /Stage counts for the period\. These are not conversion rates\./);
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(code, /%|percent|ratio|Math\.round|toFixed/i);
    assert.doesNotMatch(code.replace(FUNNEL_CAPTION, ""), /\brates?\b/i);
  });

  test("a malformed or failed response fails soft", () => {
    assert.equal(parseFunnelStages({}), null);
    assert.equal(parseFunnelStages([{ key: "entry", label: "x", count: "3", unit: "events", basis: "b" }]), null);
    assert.equal(parseFunnelStages([{ key: "entry", label: "x", count: null, unit: "pct", basis: "b" }]), null);
    assert.ok(parseFunnelStages([{ key: "entry", label: "x", count: null, unit: "events", basis: "b" }]));
    assert.match(source, /role="alert"/);
    assert.match(source, /Retry/);
  });

  test("the two pages mount it with their own endpoint and filters only", () => {
    const brand = readFileSync("src/app/(withSidebar)/dashboard/brand/analytics/page.tsx", "utf8");
    const creator = readFileSync("src/app/(withSidebar)/dashboard/creator/analytics/page.tsx", "utf8");
    assert.match(brand, /endpoint="\/api\/brand\/analytics\/funnel"/);
    assert.match(brand, /campaignId: filters\.campaignId/);
    assert.match(creator, /endpoint="\/api\/creator\/analytics\/funnel"/);
    assert.match(creator, /experienceId: filters\.experienceId/);
  });
});
