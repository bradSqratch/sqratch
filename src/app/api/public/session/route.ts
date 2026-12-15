import { NextRequest, NextResponse } from "next/server";
import { resolveSession } from "@/lib/auth-session";
import { attachSessionCookie, ensureViewerSession } from "@/lib/session";

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: NextRequest) {
  try {
    const session = await resolveSession();
    const sessionId = await ensureViewerSession({ request, userId: session?.user?.id ?? null });
    return attachSessionCookie(NextResponse.json({ ok: true }, { headers: NO_STORE }), sessionId);
  } catch {
    console.error("[public/session] Error", { outcome: "request_failed" });
    return NextResponse.json({ error: "Failed to initialize session." }, { status: 500, headers: NO_STORE });
  }
}
