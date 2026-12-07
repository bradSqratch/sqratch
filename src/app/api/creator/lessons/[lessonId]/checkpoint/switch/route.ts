import { NextRequest, NextResponse } from "next/server";
import { getCreatorContext } from "@/lib/creator-auth";
import { switchLessonToCheckpoint } from "@/lib/learning-awards";
import { learningErrorResponse } from "@/lib/learning-awards-http";

/**
 * One-way switch to checkpoint qualification. Requires a published checkpoint (409
 * otherwise). Learners who already completed the lesson and were never paid become
 * pending claims in the same transaction. Safe to repeat.
 */
export async function POST(_request: NextRequest, context: { params: Promise<{ lessonId: string }> }) {
  try {
    const creator = await getCreatorContext();
    if (!creator) return NextResponse.json({ error: "Creator access required." }, { status: 403 });

    const { lessonId } = await context.params;
    const result = await switchLessonToCheckpoint({ lessonId, ownerUserId: creator.userId });
    return NextResponse.json({ data: result }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const handled = learningErrorResponse(error);
    if (handled) return handled;
    console.error("[creator/lessons/checkpoint/switch][POST] Error:", error);
    return NextResponse.json({ error: "Failed to switch the lesson." }, { status: 500 });
  }
}
