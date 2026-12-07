import { NextRequest, NextResponse } from "next/server";
import {
  getBrandAdminContext,
  getBrandContextFailure,
  getOwnedBrandCampaign,
} from "@/lib/brand-auth";
import prisma from "@/lib/prisma";
import { getActiveCommerceConnectionAnyProvider } from "@/lib/commerce/connection-service";
import {
  evaluateCampaignReadiness,
  type CampaignReadinessConnection,
} from "@/lib/campaign-readiness";

export const dynamic = "force-dynamic";

/**
 * Advisory readiness for one campaign of the caller's CURRENT brand. Read-only:
 * it never gates saving or activating anything. The brand comes from the
 * server-side session context, never from the request.
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const brand = await getBrandAdminContext();

    if (!brand?.membership?.brand) {
      const failure = getBrandContextFailure(brand);
      return NextResponse.json(
        { error: failure.error, ...(failure.code ? { code: failure.code } : {}) },
        { status: failure.status },
      );
    }

    const brandId = brand.membership.brand.id;
    const { id } = await context.params;
    const campaign = await getOwnedBrandCampaign(id, brandId);

    if (!campaign) {
      return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
    }

    // A connection lookup failure must not break the strip: treat it as "no
    // provider limitation known" (content-only campaigns are valid anyway).
    const connectionPromise: Promise<CampaignReadinessConnection | null> =
      getActiveCommerceConnectionAnyProvider(brandId)
        .then((summary) =>
          summary
            ? {
                provider: summary.provider,
                status: summary.status,
                grantedScopes: summary.grantedScopes,
              }
            : null,
        )
        .catch(() => null);

    const [experiences, qrCodeCount, exportedBatchCount, curatedProductCount, activeRewardOfferCount, connection] =
      await Promise.all([
        prisma.campaignExperience.findMany({
          where: { campaignId: campaign.id },
          select: { experience: { select: { isActive: true } } },
        }),
        prisma.qRCode.count({ where: { campaignId: campaign.id } }),
        prisma.qRCodeBatch.count({
          where: { campaignId: campaign.id, csvExportedAt: { not: null } },
        }),
        prisma.campaignCommerceProduct.count({
          where: { campaignId: campaign.id, brandId, isActive: true },
        }),
        prisma.brandRewardOffer.count({ where: { brandId, isActive: true } }),
        connectionPromise,
      ]);

    const readiness = evaluateCampaignReadiness({
      campaign: { id: campaign.id, name: campaign.name },
      experiences: experiences.map((row) => ({ isActive: row.experience.isActive })),
      qrCodeCount,
      exportedBatchCount,
      curatedProductCount,
      activeRewardOfferCount,
      connection,
    });

    return NextResponse.json({ data: readiness });
  } catch (error) {
    console.error("[brand/campaigns/[id]/readiness][GET] Error:", error);
    return NextResponse.json(
      { error: "Failed to load campaign readiness." },
      { status: 500 },
    );
  }
}
