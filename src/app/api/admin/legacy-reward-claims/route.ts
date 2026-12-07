import { NextRequest, NextResponse } from "next/server";
import { LegacyRewardClaimStatus } from "@prisma/client";
import { getAdminContext } from "@/lib/admin-auth";
import { listLegacyRewardClaims } from "@/lib/learning-awards";

const MAX_PAGE_SIZE = 50;
const DEFAULT_PAGE_SIZE = 25;

/** Admin queue of legacy reward claims, oldest first. Learners appear by display name only, never by email. */
export async function GET(request: NextRequest) {
  try {
    const context = await getAdminContext();
    if (!context) return NextResponse.json({ error: "Admins only." }, { status: 403 });

    const params = request.nextUrl.searchParams;
    const status = params.get("status")?.trim() || "PENDING_REVIEW";
    const cursor = params.get("cursor")?.trim() || undefined;
    const rawLimit = params.get("limit");
    const limit = rawLimit === null ? DEFAULT_PAGE_SIZE : Number(rawLimit);

    if (!(Object.values(LegacyRewardClaimStatus) as string[]).includes(status)) {
      return NextResponse.json({ error: "Invalid status." }, { status: 400 });
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
      return NextResponse.json({ error: `limit must be between 1 and ${MAX_PAGE_SIZE}.` }, { status: 400 });
    }
    if (cursor && cursor.length > 100) return NextResponse.json({ error: "Invalid cursor." }, { status: 400 });

    const page = await listLegacyRewardClaims({ status: status as LegacyRewardClaimStatus, cursor, limit });
    return NextResponse.json(page, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[admin/legacy-reward-claims][GET] Error:", error);
    return NextResponse.json({ error: "Failed to load claims." }, { status: 500 });
  }
}
