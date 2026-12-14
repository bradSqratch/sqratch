/* eslint-disable @typescript-eslint/no-explicit-any -- loose Prisma-shaped fixtures */
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { NextRequest, NextResponse } from "next/server";
import {
  evaluateCampaignReadiness,
  type CampaignReadinessInput,
} from "../src/lib/campaign-readiness";
import {
  campaignWorkspaceLinks,
  campaignWorkspaceTabs,
  isCampaignWorkspaceTabActive,
} from "../src/lib/campaign-workspace";

const campaign = { id: "camp-1", name: "Spring Launch" };

function input(overrides: Partial<CampaignReadinessInput> = {}): CampaignReadinessInput {
  return {
    campaign,
    experiences: [{ isActive: true }],
    qrCodeCount: 10,
    exportedBatchCount: 1,
    curatedProductCount: 1,
    activeRewardOfferCount: 1,
    connection: { provider: "SHOPIFY", status: "CONNECTED", grantedScopes: ["read_products", "read_orders"] },
    ...overrides,
  };
}

const ids = (overrides: Partial<CampaignReadinessInput>) =>
  evaluateCampaignReadiness(input(overrides)).items.map((item) => item.id);

test("fully set up campaign has no items and is ready", () => {
  const result = evaluateCampaignReadiness(input());
  assert.equal(result.ready, true);
  assert.deepEqual(result.items, []);
});

test("content-only campaign (published experience, no commerce) has no blocker and is ready", () => {
  const result = evaluateCampaignReadiness(
    input({ connection: null, curatedProductCount: 0, activeRewardOfferCount: 0 }),
  );
  assert.equal(result.ready, true);
  assert.equal(result.items.some((item) => item.level === "BLOCKER"), false);
  assert.equal(result.items.some((item) => item.level === "PROVIDER_LIMITATION"), false);
  assert.deepEqual(result.items.map((item) => item.level), ["OPTIONAL", "OPTIONAL"]);
});

test("no attached experience is the only blocker", () => {
  const result = evaluateCampaignReadiness(input({ experiences: [] }));
  assert.equal(result.ready, false);
  assert.deepEqual(result.items.map((item) => [item.id, item.level]), [["NO_PUBLISHED_EXPERIENCE", "BLOCKER"]]);
});

test("only draft experiences attached: blocker plus draft warning", () => {
  const result = evaluateCampaignReadiness(input({ experiences: [{ isActive: false }, { isActive: false }] }));
  assert.equal(result.ready, false);
  assert.deepEqual(result.items.map((item) => item.id), ["NO_PUBLISHED_EXPERIENCE", "DRAFT_EXPERIENCE_ATTACHED"]);
  assert.match(result.items[1].message, /2 attached experiences are drafts/);
});

test("a draft next to a published experience is a warning, not a blocker", () => {
  const result = evaluateCampaignReadiness(input({ experiences: [{ isActive: true }, { isActive: false }] }));
  assert.equal(result.ready, true);
  assert.deepEqual(result.items.map((item) => [item.id, item.level]), [["DRAFT_EXPERIENCE_ATTACHED", "WARNING"]]);
});

test("QR rules: none exist, or exist but never exported", () => {
  assert.deepEqual(ids({ qrCodeCount: 0, exportedBatchCount: 0 }), ["NO_QR_CODES"]);
  assert.deepEqual(ids({ qrCodeCount: 5, exportedBatchCount: 0 }), ["QR_NOT_EXPORTED"]);
  assert.deepEqual(ids({ qrCodeCount: 5, exportedBatchCount: 2 }), []);
  const warning = evaluateCampaignReadiness(input({ qrCodeCount: 0 })).items[0];
  assert.equal(warning.level, "WARNING");
});

test("optional items for missing products and reward offer", () => {
  const result = evaluateCampaignReadiness(input({ curatedProductCount: 0, activeRewardOfferCount: 0 }));
  assert.equal(result.ready, true);
  assert.deepEqual(result.items.map((item) => [item.id, item.level]), [
    ["NO_CURATED_PRODUCTS", "OPTIONAL"],
    ["NO_REWARD_OFFER", "OPTIONAL"],
  ]);
});

test("provider limitation: Shopify without read_orders, or an unhealthy connection", () => {
  const noOrders = evaluateCampaignReadiness(
    input({ connection: { provider: "SHOPIFY", status: "CONNECTED", grantedScopes: ["read_products"] } }),
  );
  assert.equal(noOrders.ready, true);
  assert.deepEqual(noOrders.items.map((item) => [item.id, item.level]), [["ORDER_ATTRIBUTION_UNAVAILABLE", "PROVIDER_LIMITATION"]]);

  assert.deepEqual(
    ids({ connection: { provider: "COMMERCE7", status: "REQUIRES_RECONNECT", grantedScopes: [] } }),
    ["ORDER_ATTRIBUTION_UNAVAILABLE"],
  );
  // Commerce7 order attribution does not depend on a granted scope.
  assert.deepEqual(ids({ connection: { provider: "COMMERCE7", status: "CONNECTED", grantedScopes: [] } }), []);
  // A deliberately disconnected brand is content-only, not limited.
  assert.deepEqual(ids({ connection: { provider: "SHOPIFY", status: "DISCONNECTED", grantedScopes: [] } }), []);
});

test("every item has a stable id, level, message and a same-app fix link; items are ordered by level", () => {
  const result = evaluateCampaignReadiness(
    input({
      experiences: [{ isActive: false }],
      qrCodeCount: 0,
      curatedProductCount: 0,
      activeRewardOfferCount: 0,
      connection: { provider: "SHOPIFY", status: "CONNECTED", grantedScopes: [] },
    }),
  );
  assert.deepEqual(result.items.map((item) => item.id), [
    "NO_PUBLISHED_EXPERIENCE",
    "DRAFT_EXPERIENCE_ATTACHED",
    "NO_QR_CODES",
    "ORDER_ATTRIBUTION_UNAVAILABLE",
    "NO_CURATED_PRODUCTS",
    "NO_REWARD_OFFER",
  ]);
  for (const item of result.items) {
    assert.ok(item.message.length > 0);
    assert.match(item.href, /^\/dashboard\/brand\//);
  }
  assert.equal(result.items.find((item) => item.id === "NO_CURATED_PRODUCTS")!.href, "/dashboard/brand/campaigns/camp-1/products");
});

test("workspace tabs link to existing pages, scope global pages by campaignId, and highlight by pathname", () => {
  const tabs = campaignWorkspaceTabs("camp-1", "Spring Launch");
  const href = Object.fromEntries(tabs.map((tab) => [tab.key, tab.href]));
  assert.equal(href.overview, "/dashboard/brand/campaigns/camp-1/edit");
  assert.equal(href.experiences, "/dashboard/brand/campaigns/camp-1/experiences");
  assert.equal(href.products, "/dashboard/brand/campaigns/camp-1/products");
  assert.equal(href.rewards, "/dashboard/brand/rewards");
  assert.equal(href.qr, "/dashboard/brand/qr-batches?campaignId=camp-1&campaignName=Spring+Launch");
  assert.equal(href.analytics, "/dashboard/brand/analytics?campaignId=camp-1");
  assert.equal(campaignWorkspaceLinks("camp-1").newQrBatch, "/dashboard/brand/qr-batches/new?campaignId=camp-1");

  const active = (pathname: string) => tabs.filter((tab) => isCampaignWorkspaceTabActive(tab, pathname)).map((tab) => tab.key);
  assert.deepEqual(active("/dashboard/brand/campaigns/camp-1/products"), ["products"]);
  assert.deepEqual(active("/dashboard/brand/campaigns/camp-1/edit"), ["overview"]);
  assert.deepEqual(active("/dashboard/brand/campaigns/camp-10/edit"), []);
});

// ---------------------------------------------------------------------------
// Route authorization (module-mocked, same approach as the attach-experience tests)
// ---------------------------------------------------------------------------
const ROUTE = "src/app/api/brand/campaigns/[id]/readiness/route.ts";

function loadSource(path: string, modules: Record<string, unknown>) {
  const exports: Record<string, any> = {};
  const source = ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  runInNewContext(source, { exports, require: (id: string) => { if (!(id in modules)) throw new Error(`Unexpected dependency ${id}`); return modules[id]; }, console, Date, Number, JSON, Set, Math, Array, String, Boolean, Error, Promise, URLSearchParams, encodeURIComponent }, {});
  return exports;
}

function loadRoute(opts: { brandId: string | null; failure?: { status: number; error: string; code?: string }; calls?: any[] }) {
  const workspace = loadSource("src/lib/campaign-workspace.ts", {});
  const readiness = loadSource("src/lib/campaign-readiness.ts", { "@/lib/campaign-workspace": workspace });
  const db = {
    campaignExperience: { findMany: async (args: any) => { opts.calls?.push(["experiences", args]); return [{ experience: { isActive: true } }]; } },
    qRCode: { count: async (args: any) => { opts.calls?.push(["qr", args]); return 3; } },
    qRCodeBatch: { count: async (args: any) => { opts.calls?.push(["batch", args]); return 0; } },
    campaignCommerceProduct: { count: async (args: any) => { opts.calls?.push(["products", args]); return 0; } },
    brandRewardOffer: { count: async (args: any) => { opts.calls?.push(["offers", args]); return 0; } },
  };
  return loadSource(ROUTE, {
    "next/server": { NextRequest, NextResponse },
    "@/lib/brand-auth": {
      getBrandAdminContext: async () => (opts.brandId ? { membership: { brand: { id: opts.brandId, name: "Brand" } } } : null),
      getBrandContextFailure: () => opts.failure ?? { error: "Brand admin access required.", status: 403 },
      getOwnedBrandCampaign: async (id: string, ownerBrandId: string) =>
        id === "camp-1" && ownerBrandId === "brand-1" ? { id, name: "Spring Launch", slug: "c", description: null, isActive: true, brandId: ownerBrandId } : null,
    },
    "@/lib/prisma": { __esModule: true, default: db },
    "@/lib/commerce/connection-service": { getActiveCommerceConnectionAnyProvider: async () => null },
    "@/lib/campaign-readiness": readiness,
  });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (id: string) => new NextRequest(`https://example.test/api/brand/campaigns/${id}/readiness`);

test("readiness route: owner gets advisory readiness scoped to its own campaign and brand", async () => {
  const calls: any[] = [];
  const { GET } = loadRoute({ brandId: "brand-1", calls });
  const response = await GET(req("camp-1"), ctx("camp-1"));
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.equal(data.ready, true);
  assert.deepEqual(data.items.map((item: any) => item.id), ["QR_NOT_EXPORTED", "NO_CURATED_PRODUCTS", "NO_REWARD_OFFER"]);
  const byName = Object.fromEntries(calls.map(([name, args]) => [name, args.where]));
  assert.equal(byName.experiences.campaignId, "camp-1");
  assert.equal(byName.products.brandId, "brand-1");
  assert.equal(byName.offers.brandId, "brand-1");
});

test("readiness route: another brand's campaign is 404 and runs no counts", async () => {
  const calls: any[] = [];
  const { GET } = loadRoute({ brandId: "brand-2", calls });
  const response = await GET(req("camp-1"), ctx("camp-1"));
  assert.equal(response.status, 404);
  assert.equal(calls.length, 0);
});

test("readiness route: callers without brand access are rejected", async () => {
  const forbidden = await loadRoute({ brandId: null }).GET(req("camp-1"), ctx("camp-1"));
  assert.equal(forbidden.status, 403);
  const selection = await loadRoute({ brandId: null, failure: { status: 409, error: "Select an active brand before continuing.", code: "ACTIVE_BRAND_REQUIRED" } }).GET(req("camp-1"), ctx("camp-1"));
  assert.equal(selection.status, 409);
});

test("readiness route takes no client-supplied brand id and is read-only", () => {
  const source = readFileSync(ROUTE, "utf8");
  assert.doesNotMatch(source, /searchParams|x-sqratch-expected-brand|request\.json|\.(create|update|delete|upsert)\w*\(/);
  assert.match(source, /getOwnedBrandCampaign\(id, brandId\)/);
});

// ---------------------------------------------------------------------------
// Source contracts: the workspace layout is additive.
// ---------------------------------------------------------------------------
test("workspace layout adds chrome without removing or moving any existing route", () => {
  const base = "src/app/(withSidebar)/dashboard/brand";
  for (const existing of [
    `${base}/campaigns/[id]/edit/page.tsx`,
    `${base}/campaigns/[id]/experiences/page.tsx`,
    `${base}/campaigns/[id]/products/page.tsx`,
    `${base}/qr-batches/page.tsx`,
    `${base}/qr-batches/new/page.tsx`,
    `${base}/rewards/page.tsx`,
    `${base}/analytics/page.tsx`,
    `${base}/layout.tsx`,
  ]) {
    assert.ok(existsSync(existing), `${existing} must still exist`);
  }
  const layout = readFileSync(`${base}/campaigns/[id]/layout.tsx`, "utf8");
  assert.match(layout, /\{children\}/);
  assert.doesNotMatch(layout, /redirect\(|notFound\(|getBrandAdminContext|disabled/);
  const brandLayout = readFileSync(`${base}/layout.tsx`, "utf8");
  assert.match(brandLayout, /getBrandAdminContext/);
  // Tab targets are the existing pages.
  const tabs = campaignWorkspaceTabs("x").map((tab) => tab.href.split("?")[0]);
  assert.deepEqual(tabs, [
    "/dashboard/brand/campaigns/x/edit",
    "/dashboard/brand/campaigns/x/experiences",
    "/dashboard/brand/campaigns/x/products",
    "/dashboard/brand/rewards",
    "/dashboard/brand/qr-batches",
    "/dashboard/brand/analytics",
  ]);
});

test("header and readiness strip are plain links and fail soft (never block)", () => {
  const header = readFileSync("src/components/brand/campaign-workspace-header.tsx", "utf8");
  assert.match(header, /usePathname/);
  assert.match(header, /from "next\/link"/);
  assert.doesNotMatch(header, /router\.(push|replace)|preventDefault/);
  const strip = readFileSync("src/components/brand/campaign-readiness-strip.tsx", "utf8");
  assert.match(strip, /\.catch\(/);
  assert.match(strip, /if \(!readiness\)/);
  assert.doesNotMatch(strip, /disabled/);
});

test("experiences page shows creator display name only", () => {
  const page = readFileSync("src/app/(withSidebar)/dashboard/brand/campaigns/[id]/experiences/page.tsx", "utf8");
  assert.match(page, /by \{experience\.creatorName\}/);
  assert.doesNotMatch(page, /email/i);
});

import { nextReadinessStep } from "@/lib/campaign-readiness";

test("nextReadinessStep promotes the first blocker, then the first warning, never optional items", () => {
  const item = (id: string, level: string) => ({ id, level, message: id, href: "/x", linkLabel: "Go" }) as never;
  assert.equal(nextReadinessStep({ ready: true, items: [] }), null);
  assert.equal(nextReadinessStep({ ready: true, items: [item("A", "OPTIONAL"), item("B", "PROVIDER_LIMITATION")] }), null);
  assert.equal(nextReadinessStep({ ready: false, items: [item("A", "WARNING"), item("B", "BLOCKER")] })?.message, "B");
  assert.equal(nextReadinessStep({ ready: false, items: [item("A", "OPTIONAL"), item("B", "WARNING")] })?.message, "B");
});

test("campaign workspace tabs use short labels", () => {
  const labels = campaignWorkspaceTabs("c1", "Spring").map((tab) => tab.label);
  assert.ok(labels.includes("Overview"));
  assert.ok(labels.includes("Brand rewards"));
  assert.ok(!labels.some((label) => label.includes("/")));
});
