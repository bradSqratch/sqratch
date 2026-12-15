import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { awardQrScanPoint } from "@/lib/points";
import { redeemQrCodeForUser } from "@/lib/qr-redemption";
import { rateLimit, getRequestIp, rateLimitResponse } from "@/lib/rate-limit";
import { AuthResolvers, realAuthResolvers } from "@/lib/auth-session";
import { isValidSessionId } from "@/lib/session-id";
import { lockQrCodes } from "@/lib/qr-lifecycle";

const COOKIE_NAME = "sqr_session";

export async function POST(request: NextRequest) {
  return scanImpl(request, realAuthResolvers);
}

export async function scanImpl(request: NextRequest, deps: AuthResolvers) {
  try {
    const ip = getRequestIp(request);
    const rl = rateLimit(`scan:${ip}`, 60, 60 * 60 * 1000);
    if (!rl.success) {
      return rateLimitResponse(rl.resetAt);
    }

    const session = await deps.resolveSession();
    const body = await request.json();
    const qrCodeData = String(body?.qrCodeData || "").trim();

    if (!qrCodeData) {
      return NextResponse.json(
        { error: "qrCodeData is required." },
        { status: 400 },
      );
    }

    return await prisma.$transaction(async (tx) => {
    const candidate = await tx.qRCode.findUnique({ where: { qrCodeData }, select: { id: true } });
    if (candidate) await lockQrCodes(tx, [candidate.id]);
    const qr = await tx.qRCode.findUnique({
      where: { qrCodeData },
      include: {
        campaign: {
          include: {
            brand: {
              select: {
                id: true,
                slug: true,
                name: true,
              },
            },
          },
        },
      },
    });

    if (!qr || !qr.campaign) {
      return NextResponse.json(
        { error: "QR code not found." },
        { status: 404 },
      );
    }

    const rawSessionId = request.cookies.get(COOKIE_NAME)?.value || null;
    const userId = session?.user?.id || null;
    const existingSession = isValidSessionId(rawSessionId)
      ? await tx.userSession.findUnique({ where: { id: rawSessionId }, select: { id: true, userId: true } })
      : null;
    let sessionId = isValidSessionId(rawSessionId) && (!existingSession?.userId || existingSession.userId === userId)
      ? rawSessionId
      : null;
    const userEmail = session?.user?.email || null;
    const brandId = qr.campaign.brandId || null;
    const isRedeemed = qr.status === "USED";

    // A stopped code must not touch the visitor's session attribution (campaign and
    // QR on `UserSession` feed later click attribution), so it is decided first.
    if (!isRedeemed && qr.redemptionStoppedAt) {
      // NEW but stopped (USED codes returned above). The row lock taken at the top
      // orders this read after any concurrent stop or redemption. A viewer who
      // already holds an unlock for this campaign is sent on; nobody else gets a
      // new unlock, point or status change from this code.
      // Either the account already has an unlock, or this browser still holds one that
      // has not yet moved to the account (a sign-in transfer that needs a retry).
      const holders = [
        ...(userId ? [{ userId }] : []),
        ...(sessionId ? [{ anonKey: sessionId, userId: null }] : []),
      ];
      const holdsUnlock = holders.length
        ? await tx.campaignUnlock.findFirst({ where: { campaignId: qr.campaign.id, OR: holders }, select: { id: true } })
        : null;
      await tx.analyticsEvent.create({
        data: {
          name: "qr_scan_stopped",
          brandId,
          campaignId: qr.campaign.id,
          qrCodeId: qr.id,
          userId,
          // No session row is written for a stopped scan, so none is referenced.
          sessionId: null,
          pagePath: `/q/${qrCodeData}`,
          data: { batchId: qr.batchId, qrCodeData: qr.qrCodeData, holdsUnlock: Boolean(holdsUnlock) },
        },
      });
      if (holdsUnlock) {
        return NextResponse.json({ ok: true, campaignSlug: qr.campaign.slug || qr.campaign.id });
      }
      return NextResponse.json(
        {
          error: "This code is no longer accepting new redemptions. If you already unlocked this campaign, sign in to continue.",
          code: "QR_REDEMPTION_STOPPED",
          campaignSlug: qr.campaign.slug || qr.campaign.id,
        },
        { status: 409 },
      );
    }

    if (sessionId) {
      if (!existingSession) {
        // Legacy callers may arrive with a valid cookie before initializing the session.
        await tx.userSession.createMany({ data: [{ id: sessionId, anonKey: sessionId, userId }], skipDuplicates: true });
      }
      const updated = await tx.userSession.updateMany({
        where: { id: sessionId, OR: [{ userId: null }, { userId }] },
        data: { lastSeenAt: new Date(), campaignId: qr.campaign.id, qrCodeId: qr.id },
      });
      if (!updated.count) sessionId = null;
    }

    if (isRedeemed) {
      await tx.analyticsEvent.create({
        data: {
          name: "qr_scan_redeemed",
          brandId,
          campaignId: qr.campaign.id,
          qrCodeId: qr.id,
          userId,
          sessionId,
          pagePath: `/q/${qrCodeData}`,
          data: {
            batchId: qr.batchId,
            qrCodeData: qr.qrCodeData,
          },
        },
      });

      return NextResponse.json({
        ok: true,
        campaignSlug: qr.campaign.slug || qr.campaign.id,
      });
    }

    if (userId) {
      const redemptionResult = await (async () => {
        const redemption = await redeemQrCodeForUser({
          qrCodeId: qr.id,
          userId,
          userEmail,
          db: tx,
        });

        if (!redemption.redeemed) {
          return redemption;
        }

        const existingUnlock = await tx.campaignUnlock.findFirst({
          where: {
            campaignId: qr.campaign.id,
            userId,
          },
          select: { id: true },
        });

        if (!existingUnlock) {
          await tx.campaignUnlock.create({
            data: {
              campaignId: qr.campaign.id,
              userId,
              qrCodeId: qr.id,
            },
          });
        }

        await awardQrScanPoint({
          userId,
          qrCodeId: qr.id,
          db: tx,
        });

        return redemption;
      })();

      if (!redemptionResult.redeemed) {
        await tx.analyticsEvent.create({
          data: {
            name: "qr_scan_redeemed",
            brandId,
            campaignId: qr.campaign.id,
            qrCodeId: qr.id,
            userId,
            sessionId,
            pagePath: `/q/${qrCodeData}`,
            data: {
              batchId: qr.batchId,
              qrCodeData: qr.qrCodeData,
            },
          },
        });

        return NextResponse.json({
          ok: true,
          campaignSlug: qr.campaign.slug || qr.campaign.id,
        });
      }
    } else if (sessionId) {
      const existingAnonUnlock = await tx.campaignUnlock.findFirst({
        where: {
          campaignId: qr.campaign.id,
          anonKey: sessionId,
          userId: null,
        },
        select: { id: true },
      });

      if (!existingAnonUnlock) {
        // Avoid a unique-violation abort inside this transaction when the
        // same anonymous session races a scan on another code.
        await tx.campaignUnlock.createMany({
          data: [{ campaignId: qr.campaign.id, anonKey: sessionId, qrCodeId: qr.id }],
          skipDuplicates: true,
        });
      }
    }

    await tx.analyticsEvent.create({
      data: {
        name: "qr_scan",
        brandId,
        campaignId: qr.campaign.id,
        qrCodeId: qr.id,
        userId,
        sessionId,
        pagePath: `/q/${qrCodeData}`,
        data: {
          batchId: qr.batchId,
          qrCodeData: qr.qrCodeData,
        },
      },
    });

    return NextResponse.json({
      ok: true,
      campaignSlug: qr.campaign.slug || qr.campaign.id,
    });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003" && String(error.meta?.field_name || "").includes("qrCodeId")) {
      return NextResponse.json({ error: "QR code not found." }, { status: 404 });
    }
    console.error("[public/scan] Error:", error);
    return NextResponse.json(
      { error: "Failed to process QR scan." },
      { status: 500 },
    );
  }
}
