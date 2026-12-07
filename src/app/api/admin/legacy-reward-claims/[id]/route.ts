import { NextRequest, NextResponse } from "next/server";
import { getAdminContext } from "@/lib/admin-auth";
import { decideLegacyRewardClaim } from "@/lib/learning-awards";
import { learningErrorResponse } from "@/lib/learning-awards-http";

/** Grant or decline one claim. Granting pays under the unchanged lesson-completion ledger key. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await getAdminContext();
    if (!admin) return NextResponse.json({ error: "Admins only." }, { status: 403 });

    const { id } = await context.params;
    let body: { decision?: unknown; reason?: unknown } | null = null;
    try {
      body = await request.json();
    } catch {
      body = null;
    }
    const decision = body?.decision;
    if (decision !== "GRANT" && decision !== "DECLINE") {
      return NextResponse.json({ error: "decision must be GRANT or DECLINE." }, { status: 400 });
    }
    const reason = typeof body?.reason === "string" ? body.reason : null;

    const result = await decideLegacyRewardClaim({ claimId: id, actorId: admin.userId, decision, reason });

    if (result.alreadyDecided) {
      const sameDecision =
        (decision === "GRANT" && result.status === "GRANTED") || (decision === "DECLINE" && result.status === "DECLINED");
      if (!sameDecision) {
        return NextResponse.json({ error: `This claim is already ${result.status.toLowerCase().replace("_", " ")}.` }, { status: 409 });
      }
    } else if (result.status === "SUPERSEDED") {
      return NextResponse.json(
        { error: "The learner has already been rewarded for this lesson, so the claim was marked superseded and nothing was paid." },
        { status: 409 },
      );
    }

    return NextResponse.json({
      data: { status: result.status, ...(result.pointTransactionId ? { pointTransactionId: result.pointTransactionId } : {}) },
    });
  } catch (error) {
    const handled = learningErrorResponse(error);
    if (handled) return handled;
    console.error("[admin/legacy-reward-claims][POST] Error:", error);
    return NextResponse.json({ error: "Failed to decide the claim." }, { status: 500 });
  }
}
