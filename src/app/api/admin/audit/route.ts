import { NextRequest, NextResponse } from "next/server";
import { getAdminContext } from "@/lib/admin-auth";
import { ADMIN_AUDIT_ACTIONS, ADMIN_AUDIT_TARGET_TYPES } from "@/lib/admin-audit";
import prisma from "@/lib/prisma";

const MAX_PAGE_SIZE = 50;
const DEFAULT_PAGE_SIZE = 25;

/** Read-only admin audit trail. Never selects internal notes; actors are shown by id and display name only. */
export async function GET(request: NextRequest) {
  try {
    const context = await getAdminContext();
    if (!context) return NextResponse.json({ error: "Admins only." }, { status: 403 });

    const params = request.nextUrl.searchParams;
    const targetType = params.get("targetType")?.trim() || undefined;
    const targetId = params.get("targetId")?.trim() || undefined;
    const action = params.get("action")?.trim() || undefined;
    const cursor = params.get("cursor")?.trim() || undefined;
    const rawLimit = params.get("limit");
    const limit = rawLimit === null ? DEFAULT_PAGE_SIZE : Number(rawLimit);

    if (targetType && !(ADMIN_AUDIT_TARGET_TYPES as readonly string[]).includes(targetType)) {
      return NextResponse.json({ error: "Invalid targetType." }, { status: 400 });
    }
    if (action && !(ADMIN_AUDIT_ACTIONS as readonly string[]).includes(action)) {
      return NextResponse.json({ error: "Invalid action." }, { status: 400 });
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
      return NextResponse.json({ error: `limit must be between 1 and ${MAX_PAGE_SIZE}.` }, { status: 400 });
    }
    if ((targetId && targetId.length > 100) || (cursor && cursor.length > 100)) {
      return NextResponse.json({ error: "Invalid filter." }, { status: 400 });
    }

    const rows = await prisma.adminAuditEvent.findMany({
      where: { targetType, targetId, action },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, actorId: true, action: true, targetType: true, targetId: true, before: true, after: true, reason: true, createdAt: true },
    });
    const page = rows.slice(0, limit);

    const actors = await prisma.user.findMany({
      where: { id: { in: [...new Set(page.map((row) => row.actorId))] } },
      select: { id: true, name: true },
    });
    const names = new Map(actors.map((actor) => [actor.id, actor.name]));

    return NextResponse.json({
      data: page.map((row) => ({
        id: row.id,
        actor: { id: row.actorId, name: names.get(row.actorId) ?? null },
        action: row.action,
        targetType: row.targetType,
        targetId: row.targetId,
        before: row.before,
        after: row.after,
        reason: row.reason,
        createdAt: row.createdAt,
      })),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[admin/audit][GET] Error:", error);
    return NextResponse.json({ error: "Failed to load audit events." }, { status: 500 });
  }
}
