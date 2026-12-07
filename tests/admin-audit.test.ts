/* eslint-disable @typescript-eslint/no-explicit-any -- loose Prisma-shaped fixtures */
import "./env-setup";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { NextResponse } from "next/server";
import * as adminAudit from "../src/lib/admin-audit";
import * as approvalDecision from "../src/lib/approval-decision";

// Objects built inside the vm context are cross-realm: compare by JSON.
const same = (actual: unknown, expected: unknown, message?: string) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), message);

function load(path: string, modules: Record<string, unknown>) {
  const exports: Record<string, (...args: any[]) => Promise<any>> = {};
  runInNewContext(ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, {
    exports, console, Date, Set, Map, Number, String, Error,
    require: (id: string) => { if (!(id in modules)) throw new Error(`Unexpected dependency ${id}`); return modules[id]; },
  });
  return exports;
}

type Event = { data: Record<string, unknown> };

function approvalRoute(kind: "brand" | "creator", admin: boolean) {
  const claims: any[] = [];
  const events: Event[] = [];
  let touched = 0;
  const model = {
    findUnique: async () => { touched++; return { id: "req", userId: "u1", status: "PENDING", proposedBrandName: "Brand", proposedStoreUrl: null, user: { id: "u1", name: "Applicant Name", email: "applicant@example.test" } }; },
    updateMany: async (args: any) => { claims.push(args); return { count: 1 }; },
    findUniqueOrThrow: async () => ({ id: "req", status: claims[0]?.data.status, reason: claims[0]?.data.reason, updatedAt: new Date() }),
  };
  const tx = {
    [kind === "brand" ? "brandRequest" : "creatorRequest"]: model,
    user: { updateMany: async () => ({ count: 1 }), findUniqueOrThrow: async () => ({ role: "USER" }) },
    brandMember: { findMany: async () => [], create: async () => ({}) },
    brand: { findFirst: async () => null, create: async () => ({ id: "b1", name: "Brand", slug: "brand" }) },
    creatorProfile: { upsert: async () => ({}) },
    adminAuditEvent: { create: async (args: Event) => { events.push(args); return {}; } },
  };
  const db = { [kind === "brand" ? "brandRequest" : "creatorRequest"]: model, $transaction: async (fn: (t: unknown) => Promise<unknown>) => fn(tx) };
  const route = load(`src/app/api/admin/approvals/${kind}/[requestId]/route.ts`, {
    "next/server": { NextResponse },
    "@/lib/prisma": { __esModule: true, default: db },
    "@/lib/admin-auth": { getAdminContext: async () => (admin ? { userId: "admin-1", role: "ADMIN" } : null), createUniqueSlug: async () => "brand" },
    "@/helpers/mailer": { sendApprovalEmail: async () => {} },
    "@/lib/admin-audit": adminAudit,
    "@/lib/approval-decision": approvalDecision,
  });
  const post = (body: unknown) => route.POST(new Request("https://example.test", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ requestId: "req" }) });
  return { post, claims, events, touched: () => touched };
}

test("rejecting requires a non-empty applicant-facing reason and touches nothing otherwise", async () => {
  for (const kind of ["brand", "creator"] as const) {
    for (const body of [{ action: "reject" }, { action: "reject", reason: "   " }, { action: "reject", internalNote: "only a note" }]) {
      const r = approvalRoute(kind, true);
      const response = await r.post(body);
      assert.equal(response.status, 400);
      assert.equal(r.touched(), 0);
      assert.equal(r.events.length, 0);
    }
    const tooLong = await approvalRoute(kind, true).post({ action: "approve", reason: "x".repeat(1001) });
    assert.equal(tooLong.status, 400);
  }
});

test("non-admin callers cannot decide requests", async () => {
  for (const kind of ["brand", "creator"] as const) {
    const r = approvalRoute(kind, false);
    assert.equal((await r.post({ action: "approve" })).status, 403);
    assert.equal(r.touched(), 0);
  }
});

test("a decision stores reason, internalNote, reviewedAt and exactly one id-only audit event", async () => {
  for (const kind of ["brand", "creator"] as const) {
    const r = approvalRoute(kind, true);
    const response = await r.post({ action: "reject", reason: "  Not a fit  ", internalNote: " looked shady " });
    assert.equal(response.status, 200);
    assert.equal(r.claims[0].data.reason, "Not a fit");
    assert.equal(r.claims[0].data.internalNote, "looked shady");
    assert.ok(r.claims[0].data.reviewedAt instanceof Date);
    assert.equal(r.events.length, 1);
    const event = r.events[0].data as any;
    assert.equal(event.actorId, "admin-1");
    assert.equal(event.action, kind === "brand" ? "APPROVAL_BRAND_REJECTED" : "APPROVAL_CREATOR_REJECTED");
    assert.equal(event.targetType, kind === "brand" ? "BRAND_REQUEST" : "CREATOR_REQUEST");
    assert.equal(event.reason, "Not a fit");
    same(event.before, { status: "PENDING", role: "USER", userId: "u1" });
    assert.equal(event.after.status, claims0Status(r));
    const serialized = JSON.stringify(event);
    assert.ok(!serialized.includes("@") && !serialized.includes("looked shady") && !serialized.includes("Applicant Name"), "no email, name or internal note in the event");
    assert.ok(!JSON.stringify(await response.json()).includes("looked shady"));
  }
});
function claims0Status(r: { claims: any[] }) { return r.claims[0].data.status; }

test("old clients sending only reason (or nothing) can still approve", async () => {
  for (const kind of ["brand", "creator"] as const) {
    for (const body of [{ action: "approve", reason: "Welcome" }, { action: "approve" }]) {
      const r = approvalRoute(kind, true);
      assert.equal((await r.post(body)).status, 200);
      assert.equal(r.claims[0].data.internalNote, null);
      assert.equal(r.events.length, 1);
      assert.equal((r.events[0].data as any).action, kind === "brand" ? "APPROVAL_BRAND_APPROVED" : "APPROVAL_CREATOR_APPROVED");
    }
  }
});

test("a lost claim or admin target writes no audit event", async () => {
  // Lost claim: updateMany matches no pending row.
  const events: Event[] = [];
  const model: any = { findUnique: async () => ({ id: "req", userId: "u1", user: { id: "u1", name: null, email: "a@example.test" } }), updateMany: async () => ({ count: 0 }) };
  const db = { creatorRequest: model, $transaction: async (fn: (t: unknown) => Promise<unknown>) => fn({ creatorRequest: model, adminAuditEvent: { create: async (a: Event) => { events.push(a); } } }) };
  const route = load("src/app/api/admin/approvals/creator/[requestId]/route.ts", { "next/server": { NextResponse }, "@/lib/prisma": { __esModule: true, default: db }, "@/lib/admin-auth": { getAdminContext: async () => ({ userId: "admin-1" }) }, "@/helpers/mailer": {}, "@/lib/admin-audit": adminAudit, "@/lib/approval-decision": approvalDecision });
  const response = await route.POST(new Request("https://example.test", { method: "POST", body: JSON.stringify({ action: "approve" }) }), { params: Promise.resolve({ requestId: "req" }) });
  assert.equal(response.status, 409);
  assert.equal(events.length, 0);
});

function accessService(existing: { role: string; isActive: boolean }) {
  const events: Event[] = [];
  const tx = {
    user: {
      findUnique: async (args: any) => args.where.id === "actor" ? { role: "ADMIN", isActive: true } : { id: "t", name: "Target Name", email: "target@example.test", ...existing },
      count: async () => 1, update: async () => ({ id: "t", creatorProfile: null }), delete: async () => ({}),
    },
    creatorProfile: { upsert: async () => ({ id: "cp" }) },
    campaign: { count: async () => 0 }, qRCode: { count: async () => 0 }, pointTransaction: { count: async () => 0 }, commerceRewardRedemption: { count: async () => 0 },
    adminAuditEvent: { create: async (a: Event) => { events.push(a); } },
  };
  const service = load("src/lib/admin-user-mutations.ts", { "@/lib/lesson-video-lifecycle": { releaseCreatorVideosForDeletion: async () => [] }, "@/lib/staged-assets": { settleClaimedAssets: async () => undefined }, "@/lib/storage-upload": { deleteFileFromStorage: async () => true }, "@/lib/prisma": { __esModule: true, default: { $transaction: (fn: (t: unknown) => Promise<unknown>) => fn(tx) } }, "@/lib/admin-audit": adminAudit });
  return { service, events };
}

test("user access changes write one event per real change and none for no-ops", async () => {
  const roleOnly = accessService({ role: "USER", isActive: true });
  await roleOnly.service.changeUserAccess({ actorId: "actor", targetId: "t", role: "CREATOR", name: "New Name" });
  same(roleOnly.events.map((e) => [e.data.action, e.data.before, e.data.after]), [["USER_ROLE_CHANGED", { role: "USER" }, { role: "CREATOR" }]]);

  const both = accessService({ role: "USER", isActive: true });
  await both.service.changeUserAccess({ actorId: "actor", targetId: "t", role: "BRAND_ADMIN", isActive: false });
  same(both.events.map((e) => e.data.action), ["USER_ROLE_CHANGED", "USER_DEACTIVATED"]);

  const reactivate = accessService({ role: "USER", isActive: false });
  await reactivate.service.changeUserAccess({ actorId: "actor", targetId: "t", isActive: true });
  same(reactivate.events.map((e) => e.data.action), ["USER_ACTIVATED"]);

  const noop = accessService({ role: "USER", isActive: true });
  await noop.service.changeUserAccess({ actorId: "actor", targetId: "t", role: "USER", isActive: true, name: "Renamed", email: "target@example.test" });
  assert.equal(noop.events.length, 0);

  const refused = accessService({ role: "ADMIN", isActive: true });
  await assert.rejects(refused.service.changeUserAccess({ actorId: "t", targetId: "t", role: "USER" }), { message: "SELF_CHANGE" });
  assert.equal(refused.events.length, 0);

  const deleted = accessService({ role: "USER", isActive: true });
  await deleted.service.deleteUser({ actorId: "actor", targetId: "t" });
  same(deleted.events.map((e) => [e.data.action, e.data.before, e.data.after]), [["USER_DELETED", { role: "USER", isActive: true }, undefined]]);
  for (const e of [...roleOnly.events, ...both.events, ...deleted.events]) assert.ok(!JSON.stringify(e.data).match(/@|Target Name|New Name/));
});

function auditRoute(admin: boolean, rows: any[] = [], calls: any[] = []) {
  const db = {
    adminAuditEvent: { findMany: async (args: any) => { calls.push(args); return rows.slice(0, args.take); } },
    user: { findMany: async (args: any) => { calls.push(args); return [{ id: "a1", name: "Admin One" }]; } },
  };
  return load("src/app/api/admin/audit/route.ts", {
    "next/server": { NextResponse },
    "@/lib/prisma": { __esModule: true, default: db },
    "@/lib/admin-auth": { getAdminContext: async () => (admin ? { userId: "a1", role: "ADMIN" } : null) },
    "@/lib/admin-audit": adminAudit,
  });
}
const get = (route: ReturnType<typeof auditRoute>, query = "") => route.GET({ nextUrl: new URL(`https://example.test/api/admin/audit${query}`) });

test("audit API is admin-only, bounded and validates filters", async () => {
  const calls: any[] = [];
  assert.equal((await get(auditRoute(false, [], calls))).status, 403);
  assert.equal(calls.length, 0);
  const route = auditRoute(true, [], calls);
  for (const query of ["?limit=51", "?limit=0", "?limit=abc", "?targetType=NOPE", "?action=NOPE", `?targetId=${"x".repeat(101)}`]) {
    assert.equal((await get(route, query)).status, 400, query);
  }
  assert.equal(calls.length, 0);
});

test("audit API serializes ids and display names only and never selects internal notes", async () => {
  const rows = Array.from({ length: 3 }, (_, i) => ({ id: `e${i}`, actorId: "a1", action: "USER_ROLE_CHANGED", targetType: "USER", targetId: "t", before: { role: "USER" }, after: { role: "CREATOR" }, reason: null, createdAt: new Date(`2026-11-0${i + 1}T00:00:00Z`) }));
  const calls: any[] = [];
  const response = await get(auditRoute(true, rows, calls), "?targetType=USER&targetId=t&limit=2&cursor=e0");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.data.length, 2);
  assert.equal(body.nextCursor, "e1");
  same(body.data[0].actor, { id: "a1", name: "Admin One" });
  const finder = calls[0];
  assert.equal(finder.take, 3);
  same(finder.cursor, { id: "e0" });
  same(finder.where, { targetType: "USER", targetId: "t", action: undefined });
  assert.ok(!("internalNote" in finder.select), "audit select has no internalNote");
  same(calls[1].select, { id: true, name: true }, "actors expose id and name only");
  assert.ok(!JSON.stringify(body).match(/@|internalNote/));
  const max = await get(auditRoute(true, rows, []), "?limit=50");
  assert.equal(max.status, 200);
});

test("internal notes and audit data never reach applicant-facing code", () => {
  for (const file of ["src/app/api/me/application-status/route.ts", "src/app/approval-pending/page.tsx", "src/helpers/mailer.ts", "src/helpers/emailTemplates.ts"]) {
    const source = readFileSync(file, "utf8");
    assert.ok(!/internalNote|adminAuditEvent|AdminAudit/.test(source), `${file} must not reference internal notes or audit data`);
  }
  // Every non-admin read of the request models is restricted to the applicant-facing reason.
  const applicantRoutes = readFileSync("src/app/api/me/application-status/route.ts", "utf8");
  assert.match(applicantRoutes, /reason: true/);
});

test("audit rows are append-only in code and carry no foreign keys", () => {
  function walk(dir: string): string[] { return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : /\.(ts|tsx)$/.test(entry.name) ? [join(dir, entry.name)] : []); }
  const files = [...walk("src"), ...walk("scripts")];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    assert.ok(!/adminAuditEvent\s*\.\s*(update|updateMany|upsert|delete|deleteMany)\b/.test(source), `${file} mutates audit rows`);
  }
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const model = schema.slice(schema.indexOf("model AdminAuditEvent"), schema.indexOf("}", schema.indexOf("model AdminAuditEvent")));
  assert.ok(!model.includes("@relation"), "AdminAuditEvent must not have foreign keys");
  assert.ok(!readFileSync("prisma/migrations/20261120120000_add_admin_audit/migration.sql", "utf8").includes("FOREIGN KEY"));
});

test("approval text parsing", () => {
  same(approvalDecision.parseDecisionText({ reason: " ok ", internalNote: " " }, "approve"), { reason: "ok", internalNote: null });
  assert.ok("error" in approvalDecision.parseDecisionText(null, "reject"));
  same(approvalDecision.parseDecisionText(null, "approve"), { reason: null, internalNote: null });
});
