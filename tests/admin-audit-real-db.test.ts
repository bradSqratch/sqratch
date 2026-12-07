import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { NextResponse } from "next/server";
import ts from "typescript";
import { realDbTest } from "./helpers/real-db";
import * as adminAudit from "../src/lib/admin-audit";
import * as approvalDecision from "../src/lib/approval-decision";

const gate = realDbTest("ADMIN_AUDIT_REAL_DB");
process.env.EMAIL_VERIFICATION_CODE_PEPPER ||= "test-pepper-for-admin-audit";

test("admin audit trail is written atomically with each mutation", { skip: gate.skipReason }, async () => {
  const { default: db } = await import("../src/lib/prisma");
  const { changeUserAccess, deleteUser } = await import("../src/lib/admin-user-mutations");
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const ids: string[] = [];
  const brandIds: string[] = [];
  const triggers: string[] = [];
  async function user(role: "USER" | "ADMIN" = "USER") {
    const row = await db.user.create({ data: { email: `admin-audit-${ids.length}-${unique}@example.test`, role } });
    ids.push(row.id);
    return row;
  }
  const events = (targetId: string) => db.adminAuditEvent.findMany({ where: { targetId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const existingAdmins = await db.user.count({ where: { role: "ADMIN", isActive: true } });

  function approvalPost(kind: "creator" | "brand", reviewerId: string) {
    const exports: { POST?: (request: Request, context: { params: Promise<{ requestId: string }> }) => Promise<Response> } = {};
    const deps: Record<string, unknown> = {
      "next/server": { NextResponse }, "@/lib/prisma": { __esModule: true, default: db },
      "@/helpers/mailer": { sendApprovalEmail: async () => {} },
      "@/lib/admin-audit": adminAudit, "@/lib/approval-decision": approvalDecision,
      "@/lib/admin-auth": { getAdminContext: async () => ({ userId: reviewerId, role: "ADMIN" }), createUniqueSlug: async () => `audit-${unique}-${Math.random().toString(36).slice(2)}` },
    };
    runInNewContext(ts.transpileModule(readFileSync(`src/app/api/admin/approvals/${kind}/[requestId]/route.ts`, "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, { exports, require(name: string) { if (!(name in deps)) throw new Error(`Unexpected dependency ${name}`); return deps[name]; }, console });
    return (requestId: string, body: Record<string, unknown>) => exports.POST!(new Request("https://example.test", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ requestId }) });
  }

  try {
    const actor = await user("ADMIN");
    const second = await user("ADMIN");

    // 1. Access changes: exactly one event per real change, none for no-ops.
    const target = await user();
    await changeUserAccess({ actorId: actor.id, targetId: target.id, role: "CREATOR" });
    await changeUserAccess({ actorId: actor.id, targetId: target.id, isActive: false });
    await changeUserAccess({ actorId: actor.id, targetId: target.id, isActive: true });
    await changeUserAccess({ actorId: actor.id, targetId: target.id, role: "CREATOR", isActive: true, name: "Only a rename" });
    assert.deepEqual((await events(target.id)).map((e) => e.action), ["USER_ROLE_CHANGED", "USER_DEACTIVATED", "USER_ACTIVATED"]);
    const [roleEvent] = await events(target.id);
    assert.deepEqual(roleEvent.before, { role: "USER" });
    assert.deepEqual(roleEvent.after, { role: "CREATOR" });
    assert.equal(roleEvent.actorId, actor.id);
    assert.ok(!JSON.stringify(await events(target.id)).includes("@"), "no email in audit rows");

    // Refused requests write nothing.
    await assert.rejects(changeUserAccess({ actorId: actor.id, targetId: actor.id, role: "USER" }), { message: "SELF_CHANGE" });
    assert.equal((await events(actor.id)).length, 0);

    // Deletion keeps its audit row (no foreign key to the deleted user).
    await db.creatorProfile.deleteMany({ where: { userId: target.id } });
    await deleteUser({ actorId: actor.id, targetId: target.id });
    const afterDelete = await events(target.id);
    assert.deepEqual(afterDelete.map((e) => e.action), ["USER_ROLE_CHANGED", "USER_DEACTIVATED", "USER_ACTIVATED", "USER_DELETED"]);
    assert.equal(await db.user.count({ where: { id: target.id } }), 0);

    // 2. Approval decisions: one event, reviewedAt set, validation, conflicts.
    const creatorApplicant = await user();
    const creatorRequest = await db.creatorRequest.create({ data: { userId: creatorApplicant.id } });
    const creatorPost = approvalPost("creator", actor.id);
    assert.equal((await creatorPost(creatorRequest.id, { action: "reject" })).status, 400);
    assert.equal((await creatorPost(creatorRequest.id, { action: "reject", reason: "  " })).status, 400);
    assert.equal((await events(creatorRequest.id)).length, 0);
    assert.equal((await db.creatorRequest.findUniqueOrThrow({ where: { id: creatorRequest.id } })).status, "PENDING");
    assert.equal((await creatorPost(creatorRequest.id, { action: "approve", reason: "Welcome" })).status, 200);
    assert.equal((await creatorPost(creatorRequest.id, { action: "reject", reason: "late" })).status, 409);
    const decided = await db.creatorRequest.findUniqueOrThrow({ where: { id: creatorRequest.id } });
    assert.equal(decided.status, "APPROVED");
    assert.equal(decided.reason, "Welcome");
    assert.equal(decided.internalNote, null);
    assert.ok(decided.reviewedAt instanceof Date);
    const creatorEvents = await events(creatorRequest.id);
    assert.equal(creatorEvents.length, 1);
    assert.equal(creatorEvents[0].action, "APPROVAL_CREATOR_APPROVED");
    assert.deepEqual(creatorEvents[0].after, { status: "APPROVED", role: "CREATOR", userId: creatorApplicant.id });

    const brandApplicant = await user();
    const brandRequest = await db.brandRequest.create({ data: { userId: brandApplicant.id, proposedBrandName: `Audit ${unique}` } });
    const brandPost = approvalPost("brand", actor.id);
    assert.equal((await brandPost(brandRequest.id, { action: "reject", reason: "Incomplete store details", internalNote: "Looks like a duplicate" })).status, 200);
    const rejected = await db.brandRequest.findUniqueOrThrow({ where: { id: brandRequest.id } });
    assert.deepEqual([rejected.status, rejected.reason, rejected.internalNote], ["REJECTED", "Incomplete store details", "Looks like a duplicate"]);
    const brandEvents = await events(brandRequest.id);
    assert.deepEqual(brandEvents.map((e) => [e.action, e.reason]), [["APPROVAL_BRAND_REJECTED", "Incomplete store details"]]);
    assert.ok(!JSON.stringify(brandEvents).includes("duplicate"), "internal note never enters the audit row");

    // 3. Rollback: an audit write failure leaves the mutation undone and no event behind.
    const victim = await user();
    const victimApplicant = await user();
    const victimRequest = await db.creatorRequest.create({ data: { userId: victimApplicant.id } });
    const fn = `audit_fail_${unique.replace(/[^a-z0-9]/gi, "")}`;
    await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$ BEGIN IF NEW."targetId" IN ('${victim.id}', '${victimRequest.id}') THEN RAISE EXCEPTION 'forced audit failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await db.$executeRawUnsafe(`CREATE TRIGGER ${fn} BEFORE INSERT ON "AdminAuditEvent" FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
    triggers.push(fn);
    try {
      await assert.rejects(changeUserAccess({ actorId: actor.id, targetId: victim.id, role: "CREATOR" }));
      const unchanged = await db.user.findUniqueOrThrow({ where: { id: victim.id }, include: { creatorProfile: true } });
      assert.equal(unchanged.role, "USER");
      assert.equal(unchanged.creatorProfile, null);
      assert.equal((await creatorPost(victimRequest.id, { action: "approve" })).status, 500);
      const pending = await db.creatorRequest.findUniqueOrThrow({ where: { id: victimRequest.id } });
      assert.deepEqual([pending.status, pending.reviewedAt, pending.reviewedById], ["PENDING", null, null]);
      assert.equal((await db.user.findUniqueOrThrow({ where: { id: victimApplicant.id } })).role, "USER");
      assert.equal(await db.adminAuditEvent.count({ where: { targetId: { in: [victim.id, victimRequest.id] } } }), 0);
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fn} ON "AdminAuditEvent"`);
      await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
      triggers.pop();
    }

    // 4. Concurrent decisions on one request: one decision, one event.
    for (const kind of ["creator", "brand"] as const) {
      const applicant = await user();
      const request = kind === "creator" ? await db.creatorRequest.create({ data: { userId: applicant.id } }) : await db.brandRequest.create({ data: { userId: applicant.id, proposedBrandName: `Race ${unique}` } });
      const post = approvalPost(kind, actor.id);
      const results = await Promise.all([post(request.id, { action: "approve" }), post(request.id, { action: "reject", reason: "No" }), post(request.id, { action: "approve", internalNote: "dup" })]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
      const stored = kind === "creator" ? await db.creatorRequest.findUniqueOrThrow({ where: { id: request.id } }) : await db.brandRequest.findUniqueOrThrow({ where: { id: request.id } });
      const raced = await events(request.id);
      assert.equal(raced.length, 1);
      assert.equal(raced[0].action, `APPROVAL_${kind.toUpperCase()}_${stored.status}`);
      brandIds.push(...(await db.brandMember.findMany({ where: { userId: applicant.id } })).map((m) => m.brandId));
    }

    // Admin-created accounts get one USER_CREATED event; a duplicate email creates none.
    const { createUserImpl } = await import("../src/app/api/admin/user-management/get-or-create-users/route");
    const createdEmail = `admin-audit-created-${unique}@example.test`;
    const create = () => createUserImpl(new Request("https://example.test", { method: "POST", body: JSON.stringify({ name: "Created", email: createdEmail, password: "Passw0rd!x", role: "CREATOR" }) }), {
      getSession: async () => ({ user: { id: actor.id, role: "ADMIN" } }), db, sendVerificationEmail: async () => {},
    });
    const created = await create();
    assert.equal(created.status, 201);
    const createdId = (await created.json()).data.id as string;
    ids.push(createdId);
    const createdEvents = await events(createdId);
    assert.deepEqual(createdEvents.map((e) => [e.action, e.actorId, e.before, e.after]), [["USER_CREATED", actor.id, null, { role: "CREATOR", isActive: true }]]);
    assert.equal((await create()).status, 409);
    assert.equal(await db.adminAuditEvent.count({ where: { action: "USER_CREATED", actorId: actor.id } }), 1);

    // 5. Last-active-ADMIN protection still holds with audit written.
    if (existingAdmins === 0) {
      const results = await Promise.allSettled([
        changeUserAccess({ actorId: actor.id, targetId: second.id, role: "USER" }),
        changeUserAccess({ actorId: second.id, targetId: actor.id, role: "USER" }),
      ]);
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(await db.user.count({ where: { role: "ADMIN", isActive: true } }), 1);
      const survivor = await db.user.findFirstOrThrow({ where: { id: { in: [actor.id, second.id] }, role: "ADMIN", isActive: true } });
      const demoted = survivor.id === actor.id ? second.id : actor.id;
      assert.equal((await events(demoted)).filter((e) => e.action === "USER_ROLE_CHANGED").length, 1);
      assert.equal((await events(survivor.id)).filter((e) => e.action === "USER_ROLE_CHANGED").length, 0);
      const helper = await user("ADMIN");
      await assert.rejects(changeUserAccess({ actorId: helper.id, targetId: helper.id, isActive: false }), { message: "SELF_CHANGE" });
      const before = await db.adminAuditEvent.count();
      await db.user.update({ where: { id: helper.id }, data: { role: "USER" } });
      await assert.rejects(changeUserAccess({ actorId: survivor.id, targetId: survivor.id, role: "USER" }), { message: "SELF_CHANGE" });
      assert.equal(await db.adminAuditEvent.count(), before);
    }
  } finally {
    for (const fn of triggers) {
      await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fn} ON "AdminAuditEvent"`);
      await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
    }
    const requests = [...(await db.creatorRequest.findMany({ where: { userId: { in: ids } }, select: { id: true } })), ...(await db.brandRequest.findMany({ where: { userId: { in: ids } }, select: { id: true } }))].map((r) => r.id);
    await db.brandMember.deleteMany({ where: { userId: { in: ids } } });
    await db.brand.deleteMany({ where: { id: { in: brandIds } } });
    await db.creatorRequest.deleteMany({ where: { userId: { in: ids } } });
    await db.brandRequest.deleteMany({ where: { userId: { in: ids } } });
    await db.creatorProfile.deleteMany({ where: { userId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.adminAuditEvent.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { targetId: { in: [...ids, ...requests] } }] } });
  }
});
