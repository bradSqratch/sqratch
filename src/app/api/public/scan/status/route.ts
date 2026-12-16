import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { realAuthResolvers, type AuthResolvers } from "@/lib/auth-session";
import { rateLimit, getRequestIp, rateLimitResponse } from "@/lib/rate-limit";
import { isValidSessionId } from "@/lib/session-id";
import { lookupOwnScanStatus, SCAN_STATUS_NOT_CONFIRMED } from "@/lib/qr-scan-status";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: NextRequest) {
  return scanStatusImpl(request, realAuthResolvers);
}

/**
 * Read-only: tells the caller whether their own earlier scan of this code took effect. See
 * `lookupOwnScanStatus` for why every other situation answers identically.
 */
export async function scanStatusImpl(request: NextRequest, deps: AuthResolvers) {
  const limited = rateLimit(`scan-status:${getRequestIp(request)}`, 30, 10 * 60 * 1000);
  if (!limited.success) return rateLimitResponse(limited.resetAt);

  try {
    const qrCodeData = request.nextUrl.searchParams.get("qrCodeData") ?? "";
    const session = await deps.resolveSession();
    const userId = session?.user?.id ?? null;
    const rawSessionId = request.cookies.get("sqr_session")?.value ?? null;
    const browserSession = isValidSessionId(rawSessionId)
      ? await prisma.userSession.findUnique({ where: { id: rawSessionId }, select: { id: true, userId: true } })
      : null;
    const status = await lookupOwnScanStatus(prisma, {
      qrCodeData,
      userId,
      sessionId: browserSession && (!browserSession.userId || browserSession.userId === userId) ? browserSession.id : null,
    });
    return NextResponse.json({ data: status }, { headers: NO_STORE });
  } catch (error) {
    console.error("[public/scan/status][GET] Error:", error);
    // Never an answer the page could mistake for a result.
    return NextResponse.json({ data: SCAN_STATUS_NOT_CONFIRMED }, { status: 200, headers: NO_STORE });
  }
}
