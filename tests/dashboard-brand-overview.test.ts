import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import ts from "typescript";
import {
  EXPECTED_BRAND_HEADER,
  expectedBrandHeaders,
  isBrandContextMismatch,
  readSummaryBrand,
  reconcileSummaryBrand,
} from "../src/lib/dashboard-brand-view";

type Body = { code?: string; activeBrand?: unknown; data?: { cards: Record<string, unknown> } };
type Call = { model: string; method: string; args: unknown };
const plain = (value: unknown) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

function loadRoute(options: {
  role: string;
  active: unknown;
}) {
  const calls: Call[] = [];
  const counter = (model: string) => ({
    count: async (args: unknown) => {
      calls.push({ model, method: "count", args: plain(args) });
      return 3;
    },
  });
  const fakePrisma = {
    campaign: counter("campaign"),
    qRCodeBatch: counter("qRCodeBatch"),
    analyticsEvent: counter("analyticsEvent"),
    creatorRequest: counter("creatorRequest"),
    brandRequest: counter("brandRequest"),
    brand: counter("brand"),
  };
  const exportsObject: { GET?: (request: Request) => Promise<{ body: unknown; status: number }> } = {};
  const modules: Record<string, unknown> = {
    "next/server": { NextResponse: { json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }) } },
    "next-auth": { getServerSession: async () => ({ user: { id: "user-1", role: options.role, name: "B", email: "b@example.test" } }) },
    "@/app/api/auth/[...nextauth]/options": { authOptions: {} },
    "@/lib/prisma": { __esModule: true, default: fakePrisma },
    "@/lib/admin-auth": { normalizeUserRole: (role: unknown) => role },
    "@/lib/brand-context": {
      resolveActiveBrandContext: async (input: { userId?: string; minimumRole?: string }) => {
        calls.push({ model: "brandContext", method: "resolve", args: plain(input) });
        return options.active;
      },
    },
    "@/lib/customer-home": { loadCustomerHome: async () => ({}) },
    "@/lib/creator-overview": { getCreatorOverviewCards: async () => ({}) },
    "@/lib/commerce/sync-summary": { loadSyncSummaries: async () => new Map(), serializeSyncSummary: () => null },
    "@/lib/commerce/connection-service": { getActiveCommerceConnectionAnyProvider: async () => null, isConnectionUsable: () => false },
  };
  const source = readFileSync("src/app/api/me/dashboard-summary/route.ts", "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  runInNewContext(js, {
    exports: exportsObject,
    Date,
    Set,
    Map,
    URL,
    Promise,
    console,
    require(name: string) {
      if (name in modules) return modules[name];
      throw new Error(`Unexpected dependency: ${name}`);
    },
  });
  const GET = async (request: Request) => {
    const response = await exportsObject.GET!(request);
    return { status: response.status, body: plain(response.body) as Body };
  };
  return { GET, calls };
}

const brandA = { id: "brand-a", name: "Brand A", slug: "a", isActive: true };
const activeFor = (brand: typeof brandA) => ({
  userId: "user-1",
  globalRole: "BRAND_ADMIN",
  selectionRequired: false,
  brands: [],
  membership: { id: "m1", role: "MANAGER", brand },
});
const campaignScope = (calls: Call[]) =>
  calls.filter((call) => call.model === "campaign" || call.model === "qRCodeBatch" || call.model === "analyticsEvent");

test("brand overview counts only the brand resolved from the user's memberships", async () => {
  const route = loadRoute({ role: "BRAND_ADMIN", active: activeFor(brandA) });
  // A client-supplied brand id in the query string or header is never used to scope data.
  const response = await route.GET(new Request("http://localhost/api/me/dashboard-summary?brandId=evil-brand", { headers: { "x-brand-id": "evil-brand" } }));
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data!.cards.activeBrand, { id: "brand-a", name: "Brand A" });
  const scoped = campaignScope(route.calls);
  assert.equal(scoped.length, 3);
  const serialized = JSON.stringify(scoped.map((call) => call.args));
  assert.match(serialized, /brand-a/);
  assert.doesNotMatch(serialized, /evil-brand/);
  const resolve = route.calls.find((call) => call.model === "brandContext");
  assert.deepEqual(resolve?.args, { userId: "user-1", minimumRole: "MANAGER" });
});

test("a matching expected-brand header is accepted and still answered for the resolved brand", async () => {
  const route = loadRoute({ role: "BRAND_ADMIN", active: activeFor(brandA) });
  const response = await route.GET(new Request("http://localhost/api/me/dashboard-summary", { headers: { [EXPECTED_BRAND_HEADER]: "brand-a" } }));
  assert.equal(response.status, 200);
  assert.equal((response.body.data!.cards.activeBrand as { id: string }).id, "brand-a");
});

test("an expected brand that is not the active brand is refused without reading any brand data", async () => {
  const route = loadRoute({ role: "BRAND_ADMIN", active: activeFor(brandA) });
  const response = await route.GET(new Request("http://localhost/api/me/dashboard-summary", { headers: { [EXPECTED_BRAND_HEADER]: "brand-b" } }));
  assert.equal(response.status, 409);
  assert.equal(response.body.code, "BRAND_CONTEXT_MISMATCH");
  assert.deepEqual(response.body.activeBrand, { id: "brand-a", name: "Brand A" });
  assert.equal(response.body.data, undefined);
  assert.equal(campaignScope(route.calls).length, 0);
});

test("a user with several brands and none selected must choose before any numbers load", async () => {
  const route = loadRoute({ role: "BRAND_ADMIN", active: { userId: "user-1", globalRole: "BRAND_ADMIN", selectionRequired: true, brands: [{ id: "brand-a" }, { id: "brand-b" }], membership: null } });
  const response = await route.GET(new Request("http://localhost/api/me/dashboard-summary", { headers: { [EXPECTED_BRAND_HEADER]: "brand-a" } }));
  assert.equal(response.status, 409);
  assert.equal(response.body.code, "ACTIVE_BRAND_REQUIRED");
  assert.equal(campaignScope(route.calls).length, 0);
});

test("the Super Admin overview is unchanged: platform totals, no brand scoping or expected-brand check", async () => {
  const route = loadRoute({ role: "ADMIN", active: activeFor(brandA) });
  const response = await route.GET(new Request("http://localhost/api/me/dashboard-summary", { headers: { [EXPECTED_BRAND_HEADER]: "brand-b" } }));
  assert.equal(response.status, 200);
  assert.equal(response.body.data!.cards.activeBrand, undefined);
  assert.equal(response.body.data!.cards.totalBrands, 3);
  assert.equal(route.calls.some((call) => call.model === "brandContext"), false);
});

test("readSummaryBrand reads only a well-formed active brand", () => {
  assert.deepEqual(readSummaryBrand({ cards: { activeBrand: { id: "b1", name: "One" } } }), { id: "b1", name: "One" });
  assert.equal(readSummaryBrand({ cards: {} }), null);
  assert.equal(readSummaryBrand({ cards: { activeBrand: { id: "", name: "x" } } }), null);
  assert.equal(readSummaryBrand({ cards: { activeBrand: { id: 5 } } }), null);
  assert.equal(readSummaryBrand(null), null);
});

test("reconcileSummaryBrand tells a first load, a refresh and a brand switch apart", () => {
  assert.equal(reconcileSummaryBrand(null, "b1"), "initial");
  assert.equal(reconcileSummaryBrand("b1", "b1"), "same");
  assert.equal(reconcileSummaryBrand("b1", "b2"), "switched");
  assert.equal(reconcileSummaryBrand("b1", null), "switched");
});

test("only a 409 BRAND_CONTEXT_MISMATCH counts as a stale brand view", () => {
  assert.equal(isBrandContextMismatch(409, { code: "BRAND_CONTEXT_MISMATCH" }), true);
  assert.equal(isBrandContextMismatch(409, { code: "ACTIVE_BRAND_REQUIRED" }), false);
  assert.equal(isBrandContextMismatch(500, { code: "BRAND_CONTEXT_MISMATCH" }), false);
  assert.equal(isBrandContextMismatch(409, null), false);
});

test("the expected-brand header is only sent once a brand is on screen", () => {
  assert.equal(expectedBrandHeaders(null), undefined);
  assert.deepEqual(expectedBrandHeaders("b1"), { [EXPECTED_BRAND_HEADER]: "b1" });
});

test("the Brand Admin overview mounts the shared selector, keyed by the brand on screen, for Brand Admins only", () => {
  const page = readFileSync("src/app/(withSidebar)/dashboard/page.tsx", "utf8");
  assert.match(page, /import \{ BrandSelector \} from "@\/components\/brand\/brand-selector"/);
  assert.match(page, /summary\.role === "BRAND_ADMIN" \? \(\s*(?:\/\/[^\n]*\n\s*)?<BrandSelector key=\{summaryBrand\?\.id \?\? "no-brand"\} \/>/);
  // The refresh names the brand on screen, and a stale view is replaced by loading, not old numbers.
  assert.match(page, /headers: expectedBrandHeaders\(displayedBrandIdRef\.current\)/);
  assert.match(page, /isBrandContextMismatch\(err\.response\?\.status, responseData\)[\s\S]*?setSummary\(null\);[\s\S]*?setLoading\(true\)/);
  // ADMIN keeps its own stats path.
  assert.match(page, /role === "ADMIN" \? \[fetchStats\(\), fetchSummary\(\)\] : \[fetchSummary\(\)\]/);
});

test("the summary route resolves the brand server-side and never scopes by a client brand id", () => {
  const route = readFileSync("src/app/api/me/dashboard-summary/route.ts", "utf8");
  assert.match(route, /resolveActiveBrandContext\(\{\s*userId,\s*minimumRole: "MANAGER",?\s*\}\)/);
  assert.doesNotMatch(route, /searchParams\.get\("brand/);
  assert.doesNotMatch(route, /brandId:\s*expectedBrandId/);
  assert.match(route, /expectedBrandId && expectedBrandId !== brand\?\.id/);
});
