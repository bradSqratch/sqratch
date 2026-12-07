import { NextRequest, NextResponse } from "next/server";
import { getCreatorContext } from "@/lib/creator-auth";
import prisma from "@/lib/prisma";
import { resolveCommerceClickAnalyticsDateRange } from "@/lib/commerce/commerce-click-analytics";
import { parseOrderDateBasis } from "@/lib/commerce/order-date-basis";
import { buildReportMeta, requestedFilterNames } from "@/lib/report-meta";
import {
  buildFunnelStageCounts,
  FunnelScopeNotFoundError,
  type FunnelDb,
} from "@/lib/analytics-funnel";

/**
 * CREATOR funnel stage counts (P41). Scoped to experiences the authenticated
 * creator owns, resolved server-side. An `experienceId` the creator does not own
 * is a 404, indistinguishable from one that does not exist. Stage counts only:
 * no rate, no money, no campaign id, no customer or learner identity.
 */
export async function GET(request: NextRequest) {
  return creatorFunnelGetImpl(request, getCreatorContext);
}

export async function creatorFunnelGetImpl(
  request: NextRequest,
  getContext: typeof getCreatorContext,
  db: FunnelDb = prisma,
) {
  try {
    const creator = await getContext();
    if (!creator) return NextResponse.json({ error: "Creator access required." }, { status: 403 });
    const params = request.nextUrl.searchParams;

    const resolved = resolveCommerceClickAnalyticsDateRange({
      dateFrom: params.get("dateFrom") ?? params.get("from"),
      dateTo: params.get("dateTo") ?? params.get("to"),
      now: new Date(),
    });
    if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: 400 });
    const { start, end } = resolved.range;
    const orderDateBasis = parseOrderDateBasis(params.get("dateBasis"));
    if (!orderDateBasis) {
      return NextResponse.json({ error: "dateBasis must be provider or ingested." }, { status: 400 });
    }
    const experienceId = params.get("experienceId")?.trim() || null;

    const stages = await buildFunnelStageCounts({
      scope: { creatorProfileId: creator.creatorProfile.id, experienceId },
      from: start,
      to: end,
      db,
      orderDateBasis,
    });

    return NextResponse.json({
      data: {
        range: { start: start.toISOString(), end: end.toISOString() },
        meta: buildReportMeta({
          period: { start, end },
          dateBasis: "event",
          scope: experienceId ? "experience" : "creator",
          appliedFilters: experienceId ? { experienceId } : {},
          unsupportedFilters: requestedFilterNames(params, ["campaignId"]),
        }),
        stages,
      },
    });
  } catch (error) {
    if (error instanceof FunnelScopeNotFoundError) {
      return NextResponse.json({ error: "Experience not found." }, { status: 404 });
    }
    console.error("[creator/analytics/funnel][GET] Error:", error);
    return NextResponse.json({ error: "Failed to load funnel stage counts." }, { status: 500 });
  }
}
