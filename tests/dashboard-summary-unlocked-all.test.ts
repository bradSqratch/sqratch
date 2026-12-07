import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import ts from "typescript";

type Call = { name: string; args: unknown };
// Values built inside the vm realm are not reference-equal to this realm; compare plain JSON.
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

function loadRoute(options: { session: unknown; unlocks: Array<{ campaignId: string }>; experiences: unknown[] }) {
  const calls: Call[] = [];
  const exportsObject: { GET?: (request: Request) => Promise<{ body: unknown; status: number }> } = {};
  const fakePrisma = {
    campaignUnlock: {
      findMany: async (args: unknown) => {
        calls.push({ name: "campaignUnlock.findMany", args: plain(args) });
        return options.unlocks;
      },
    },
    experience: {
      findMany: async (args: unknown) => {
        calls.push({ name: "experience.findMany", args: plain(args) });
        return options.experiences;
      },
    },
  };
  const loadCustomerHome = async (userId: string) => {
    calls.push({ name: "loadCustomerHome", args: userId });
    return { unlockedExperiences: [{ slug: "capped-only", title: "Capped", coverImageUrl: null, creatorName: null, href: "/x/capped-only" }], unlockedExperiencesTotal: 30 };
  };
  const modules: Record<string, unknown> = {
    "next/server": { NextResponse: { json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }) } },
    "next-auth": { getServerSession: async () => options.session },
    "@/app/api/auth/[...nextauth]/options": { authOptions: {} },
    "@/lib/prisma": { __esModule: true, default: fakePrisma },
    "@/lib/admin-auth": { normalizeUserRole: (role: unknown) => (role === "USER" || role === "CUSTOMER" ? "USER" : role === "ADMIN" ? "ADMIN" : null) },
    "@/lib/brand-context": { resolveActiveBrandContext: async () => null },
    "@/lib/customer-home": { loadCustomerHome },
    "@/lib/creator-overview": { getCreatorOverviewCards: async () => ({}) },
    "@/lib/commerce/sync-summary": { loadSyncSummaries: async () => new Map() },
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
  // Normalize across the vm realm so deep-equal assertions compare plain values.
  const GET = async (request: Request) => {
    const response = await exportsObject.GET!(request);
    return { status: response.status, body: JSON.parse(JSON.stringify(response.body)) };
  };
  return { GET, calls };
}

const customer = { user: { id: "user-1", role: "USER", name: "C", email: "c@example.test" } };
const experience = (slug: string) => ({ slug, title: slug, coverImageUrl: null, creator: { displayName: "Maker" } });

test("unlocked=all returns the bounded full list through the same unlock and active rule", async () => {
  const route = loadRoute({ session: customer, unlocks: [{ campaignId: "c1" }, { campaignId: "c2" }], experiences: [experience("a"), experience("b")] });
  const response = await route.GET(new Request("http://localhost/api/me/dashboard-summary?unlocked=all"));
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data.unlockedExperiences.map((item: { slug: string }) => item.slug), ["a", "b"]);
  assert.equal(response.body.data.unlockedExperiences[0].href, "/x/a");
  assert.equal(response.body.data.unlockedExperiences[0].creatorName, "Maker");
  assert.equal(route.calls.some((call) => call.name === "loadCustomerHome"), false, "the capped home loader is not used for the full list");
  const unlockQuery = route.calls.find((call) => call.name === "campaignUnlock.findMany")!.args as { where: { userId: string } };
  assert.deepEqual(unlockQuery.where, { userId: "user-1" });
  const experienceQuery = route.calls.find((call) => call.name === "experience.findMany")!.args as { where: unknown; take: number };
  assert.equal(experienceQuery.take, 100);
  assert.deepEqual(experienceQuery.where, { isActive: true, campaigns: { some: { campaignId: { in: ["c1", "c2"] } } } });
});

test("unlocked=all with no unlocks returns an empty list without querying experiences", async () => {
  const route = loadRoute({ session: customer, unlocks: [], experiences: [experience("x")] });
  const response = await route.GET(new Request("http://localhost/api/me/dashboard-summary?unlocked=all"));
  assert.deepEqual(response.body.data.unlockedExperiences, []);
  assert.equal(route.calls.some((call) => call.name === "experience.findMany"), false);
});

test("without the flag the customer summary keeps the capped home payload", async () => {
  const route = loadRoute({ session: customer, unlocks: [{ campaignId: "c1" }], experiences: [experience("a")] });
  const response = await route.GET(new Request("http://localhost/api/me/dashboard-summary"));
  assert.equal(response.body.data.unlockedExperiences[0].slug, "capped-only");
  assert.equal(response.body.data.unlockedExperiencesTotal, 30);
  assert.equal(route.calls.some((call) => call.name === "experience.findMany"), false);
});

test("unlocked=all still requires a signed-in session", async () => {
  const route = loadRoute({ session: null, unlocks: [{ campaignId: "c1" }], experiences: [experience("a")] });
  const response = await route.GET(new Request("http://localhost/api/me/dashboard-summary?unlocked=all"));
  assert.equal(response.status, 401);
  assert.equal(route.calls.length, 0);
});

test("dashboard shows View all only while more unlocked experiences exist than the summary lists", () => {
  const page = readFileSync("src/app/(withSidebar)/dashboard/page.tsx", "utf8");
  assert.match(page, /\/api\/me\/dashboard-summary\?unlocked=all/);
  assert.match(
    page,
    /allExperiences === null && \(summary\.unlockedExperiencesTotal \?\? 0\) > \(summary\.unlockedExperiences \?\? \[\]\)\.length/,
  );
});
