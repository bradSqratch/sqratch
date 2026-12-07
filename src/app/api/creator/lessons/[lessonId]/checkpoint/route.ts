import { NextRequest, NextResponse } from "next/server";
import { getCreatorContext } from "@/lib/creator-auth";
import { getCreatorCheckpoint, publishCheckpoint } from "@/lib/learning-awards";
import { learningErrorResponse } from "@/lib/learning-awards-http";

const NO_STORE = { "Cache-Control": "private, no-store" };

/** Owner only: the one place the correct answer is returned. 404 for anyone else's lesson. */
export async function GET(_request: NextRequest, context: { params: Promise<{ lessonId: string }> }) {
  try {
    const creator = await getCreatorContext();
    if (!creator) return NextResponse.json({ error: "Creator access required." }, { status: 403 });

    const { lessonId } = await context.params;
    const checkpoint = await getCreatorCheckpoint({ lessonId, ownerUserId: creator.userId });
    if (!checkpoint) return NextResponse.json({ error: "Lesson not found." }, { status: 404 });

    return NextResponse.json({ data: checkpoint }, { headers: NO_STORE });
  } catch (error) {
    console.error("[creator/lessons/checkpoint][GET] Error:", error);
    return NextResponse.json({ error: "Failed to load the checkpoint." }, { status: 500 });
  }
}

/** Publishes the next immutable version; the previous version is retired. */
export async function POST(request: NextRequest, context: { params: Promise<{ lessonId: string }> }) {
  try {
    const creator = await getCreatorContext();
    if (!creator) return NextResponse.json({ error: "Creator access required." }, { status: 403 });

    const { lessonId } = await context.params;
    let body: Record<string, unknown> | null = null;
    try {
      body = await request.json();
    } catch {
      body = null;
    }
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "A JSON body is required." }, { status: 400 });
    }

    const published = await publishCheckpoint({
      lessonId,
      ownerUserId: creator.userId,
      prompt: body.prompt as string,
      options: body.options as string[],
      correctOptionIndex: body.correctOptionIndex as number,
    });
    return NextResponse.json({ data: published }, { status: 201, headers: NO_STORE });
  } catch (error) {
    const handled = learningErrorResponse(error);
    if (handled) return handled;
    console.error("[creator/lessons/checkpoint][POST] Error:", error);
    return NextResponse.json({ error: "Failed to publish the checkpoint." }, { status: 500 });
  }
}
