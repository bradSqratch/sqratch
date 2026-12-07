import { NextRequest, NextResponse } from "next/server";
import { getBrandAdminContext, getBrandContextFailure } from "@/lib/brand-auth";
import prisma from "@/lib/prisma";
import { resolveCommerceClickAnalyticsDateRange } from "@/lib/commerce/commerce-click-analytics";
import { parseOrderDateBasis } from "@/lib/commerce/order-date-basis";
import { buildReportMeta } from "@/lib/report-meta";
import {
  buildFunnelStageCounts,
  FunnelScopeNotFoundError,
  type FunnelDb,
} from "@/lib/analytics-funnel";

/**
 * BRAND funnel stage counts (P41). The brand is always the authenticated one;
 * there is no `brandId` parameter. A `campaignId` must be one of that brand's own
 * campaigns, else 404 (the same answer an unknown id gets). Stage counts only:
 * no rate, no money, no customer or learner identity.
 */
export async function GET(request: NextRequest) {
  return brandFunnelGetImpl(request, getBrandAdminContext);
}

export async function brandFunnelGetImpl(
  request: NextRequest,
  getContext: typeof getBrandAdminContext,
  db: FunnelDb = prisma,
) {
  try {
    const context = await getContext();
    if (!context?.membership?.brand) {
      const failure = getBrandContextFailure(context);
      return NextResponse.json(
        { error: failure.error, ...(failure.code ? { code: failure.code } : {}) },
        { status: failure.status },
      );
    }
    const brandId = context.membership.brand.id;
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
    const campaignId = params.get("campaignId")?.trim() || null;

    const stages = await buildFunnelStageCounts({
      scope: { brandId, campaignId },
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
          scope: campaignId ? "campaign" : "whole brand",
          appliedFilters: campaignId ? { campaignId } : {},
        }),
        stages,
      },
    });
  } catch (error) {
    if (error instanceof FunnelScopeNotFoundError) {
      return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
    }
    console.error("[brand/analytics/funnel][GET] Error:", error);
    return NextResponse.json({ error: "Failed to load funnel stage counts." }, { status: 500 });
  }
}
