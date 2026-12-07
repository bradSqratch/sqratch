import { NextRequest, NextResponse } from "next/server";
import { getExperienceAccessContext } from "@/lib/experience-access";
import {
  getLearnerLessonState,
  getPublicCheckpoint,
  submitCheckpointAnswer,
  type AwardOutcome,
} from "@/lib/learning-awards";
import { learningErrorResponse } from "@/lib/learning-awards-http";
import prisma from "@/lib/prisma";

const NO_STORE = { "Cache-Control": "private, no-store" };

type RouteContext = { params: Promise<{ experienceSlug: string; lessonId: string }> };

/** Same access rules as the lesson route: published experience, active lesson and course, private-course access. */
async function resolveLesson(request: NextRequest, context: RouteContext) {
  const { experienceSlug, lessonId } = await context.params;
  const access = await getExperienceAccessContext(experienceSlug, request);
  if (!access) return { error: NextResponse.json({ error: "Experience not found." }, { status: 404 }) } as const;

  const lesson = await prisma.lesson.findFirst({
    where: { id: lessonId, isActive: true, course: { experienceId: access.experience.id, isActive: true } },
    select: { id: true, course: { select: { access: true } } },
  });
  if (!lesson) return { error: NextResponse.json({ error: "Lesson not found." }, { status: 404 }) } as const;

  if (lesson.course.access === "PRIVATE" && !access.canAccessPrivate) {
    return { error: NextResponse.json({ error: "You do not have access to this lesson." }, { status: 403 }) } as const;
  }
  return { access, lessonId: lesson.id } as const;
}

/** The question and options, never the answer. Anonymous viewers get `requiresSignIn`. */
export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const resolved = await resolveLesson(request, context);
    if ("error" in resolved) return resolved.error;
    const { access, lessonId } = resolved;
    const userId = access.viewer.userId;

    const state = await getLearnerLessonState({ userId, lessonId });
    const isCheckpoint = state.participationPolicy === "CHECKPOINT";
    const checkpoint = isCheckpoint ? await getPublicCheckpoint(lessonId) : null;

    return NextResponse.json(
      {
        data: {
          checkpoint,
          qualified: state.qualified,
          claimStatus: state.claimStatus,
          requiresSignIn: isCheckpoint && !userId,
        },
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    console.error("[public/experience/lessons/checkpoint][GET] Error:", error);
    return NextResponse.json({ error: "Failed to load the checkpoint." }, { status: 500 });
  }
}

const awardedPoints = (...outcomes: Array<AwardOutcome | undefined>) =>
  outcomes.reduce((sum, outcome) => sum + (outcome?.status === "AWARDED" ? outcome.points ?? 0 : 0), 0);

/** Signed-in only. Returns the result and nothing else: no answer, no selected option. */
export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const resolved = await resolveLesson(request, context);
    if ("error" in resolved) return resolved.error;
    const { access, lessonId } = resolved;

    const userId = access.viewer.userId;
    if (!userId) return NextResponse.json({ error: "Sign in to answer." }, { status: 401 });

    let body: { checkpointId?: unknown; selectedIndex?: unknown } | null = null;
    try {
      body = await request.json();
    } catch {
      body = null;
    }
    const checkpointId = typeof body?.checkpointId === "string" ? body.checkpointId.trim() : "";
    const selectedIndex = body?.selectedIndex;
    if (!checkpointId || typeof selectedIndex !== "number" || !Number.isInteger(selectedIndex) || selectedIndex < 0) {
      return NextResponse.json({ error: "checkpointId and selectedIndex are required." }, { status: 400 });
    }

    const outcome = await submitCheckpointAnswer({
      userId,
      lessonId,
      checkpointId,
      selectedIndex,
      isOwner: access.isCreatorOwner,
    });

    if (outcome.result === "RATE_LIMITED") {
      const retryAfter = Math.max(1, Math.ceil(((outcome.retryAt?.getTime() ?? Date.now()) - Date.now()) / 1000));
      return NextResponse.json(
        { data: { result: "RATE_LIMITED", retryAt: outcome.retryAt?.toISOString() } },
        { status: 429, headers: { ...NO_STORE, "Retry-After": String(retryAfter) } },
      );
    }

    const pointsAwarded = awardedPoints(outcome.lesson, outcome.course);
    return NextResponse.json(
      { data: { result: outcome.result, ...(pointsAwarded > 0 ? { pointsAwarded } : {}) } },
      { headers: NO_STORE },
    );
  } catch (error) {
    const handled = learningErrorResponse(error);
    if (handled) return handled;
    console.error("[public/experience/lessons/checkpoint][POST] Error:", error);
    return NextResponse.json({ error: "Failed to submit the answer." }, { status: 500 });
  }
}
