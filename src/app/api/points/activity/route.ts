import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import { getUserPointsActivity, InvalidPointsCursorError } from "@/lib/points";

export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const cursor = request.nextUrl.searchParams.get("cursor");
  try {
    const data = await getUserPointsActivity(session.user.id, cursor);
    return NextResponse.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof InvalidPointsCursorError) {
      return NextResponse.json({ error: "This activity page is no longer available." }, { status: 400 });
    }
    console.error("[points/activity] Failed to load activity", error);
    return NextResponse.json({ error: "Could not load points activity." }, { status: 500 });
  }
}
