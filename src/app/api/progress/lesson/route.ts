import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import {
  createAnalyticsEvent,
  getExperienceAccessContext,
  getViewerContext,
  resolvePublicCampaignId,
} from "@/lib/experience-access";
import {
  attachSessionCookie,
  ensureViewerSession,
  getViewerSessionRecord,
} from "@/lib/session";
import { resolveValidatedPublicCampaignContext } from "@/lib/campaign-context";
import { raiseLessonProgress, resolveLessonEventName, type LessonEventName } from "@/lib/lesson-progress";
import { settleCourseAward, settleLessonAward } from "@/lib/learning-awards";

function buildProgressWhere(
  userId: string | null,
  sessionId: string | null,
  lessonIds: string[],
) {
  if (userId) {
    return {
      userId,
      lessonId: {
        in: lessonIds,
      },
    };
  }

  if (sessionId) {
    return {
      sessionId,
      lessonId: {
        in: lessonIds,
      },
    };
  }

  return null;
}

export async function GET(request: NextRequest) {
  try {
    const experienceSlug = request.nextUrl.searchParams.get("experienceSlug");
    const courseId = request.nextUrl.searchParams.get("courseId");
    const lessonId = request.nextUrl.searchParams.get("lessonId");
    const viewer = await getViewerContext(request);

    let courseIds: string[] = [];
    let lessonIds: string[] = [];

    if (experienceSlug) {
      const access = await getExperienceAccessContext(experienceSlug, request);

      if (!access) {
        return NextResponse.json(
          { error: "Experience not found." },
          { status: 404 },
        );
      }

      const courses = await prisma.course.findMany({
        where: {
          experienceId: access.experience.id,
          isActive: true,
          ...(access.canAccessPrivate
            ? {}
            : {
                access: "PUBLIC",
              }),
        },
        select: {
          id: true,
          lessons: {
            where: { isActive: true },
            select: {
              id: true,
            },
          },
        },
      });

      courseIds = courses.map((course) => course.id);
      lessonIds = courses.flatMap((course) =>
        course.lessons.map((lesson) => lesson.id),
      );
    } else if (courseId) {
      const course = await prisma.course.findUnique({
        where: { id: courseId },
        select: {
          id: true,
          isActive: true,
          access: true,
          experience: {
            select: {
              slug: true,
            },
          },
          lessons: {
            where: { isActive: true },
            select: { id: true },
          },
        },
      });

      if (!course) {
        return NextResponse.json(
          { error: "Course not found." },
          { status: 404 },
        );
      }

      const access = await getExperienceAccessContext(
        course.experience.slug,
        request,
      );

      if (!access) {
        return NextResponse.json(
          { error: "Experience not found." },
          { status: 404 },
        );
      }

      if (!course.isActive && !access.isCreatorOwner) {
        return NextResponse.json({ error: "Course not found." }, { status: 404 });
      }

      if (course.access === "PRIVATE" && !access.canAccessPrivate) {
        return NextResponse.json({ data: { lessonProgress: [], courseProgress: [] } });
      }

      courseIds = [course.id];
      lessonIds = course.lessons.map((lesson) => lesson.id);
    } else if (lessonId) {
      lessonIds = [lessonId];

      const lesson = await prisma.lesson.findUnique({
        where: { id: lessonId },
        select: {
          courseId: true,
          isActive: true,
          course: {
            select: {
              isActive: true,
              access: true,
              experience: {
                select: {
                  slug: true,
                },
              },
            },
          },
        },
      });

      if (!lesson) {
        return NextResponse.json(
          { error: "Lesson not found." },
          { status: 404 },
        );
      }

      const access = await getExperienceAccessContext(
        lesson.course.experience.slug,
        request,
      );

      if (!access) {
        return NextResponse.json(
          { error: "Experience not found." },
          { status: 404 },
        );
      }

      if ((!lesson.isActive || !lesson.course.isActive) && !access.isCreatorOwner) {
        return NextResponse.json({ error: "Lesson not found." }, { status: 404 });
      }

      if (lesson.course.access === "PRIVATE" && !access.canAccessPrivate) {
        return NextResponse.json({ data: { lessonProgress: [], courseProgress: [] } });
      }

      courseIds = [lesson.courseId];
    }

    if (lessonIds.length === 0) {
      return NextResponse.json({
        data: {
          lessonProgress: [],
          courseProgress: [],
        },
      });
    }

    const progressWhere = buildProgressWhere(
      viewer.userId,
      viewer.sessionId,
      lessonIds,
    );

    const progressRows = progressWhere
      ? await prisma.lessonProgress.findMany({
          where: progressWhere,
          select: {
            lessonId: true,
            isCompleted: true,
            lastPositionSeconds: true,
            updatedAt: true,
            lesson: {
              select: {
                courseId: true,
              },
            },
          },
        })
      : [];

    const courseStats = new Map<
      string,
      { totalLessons: number; completedLessons: number }
    >();

    if (courseIds.length > 0) {
      const totals = await prisma.lesson.groupBy({
        by: ["courseId"],
        where: {
          isActive: true,
          courseId: {
            in: courseIds,
          },
        },
        _count: {
          _all: true,
        },
      });

      for (const item of totals) {
        courseStats.set(item.courseId, {
          totalLessons: item._count._all,
          completedLessons: 0,
        });
      }
    }

    for (const row of progressRows) {
      const courseIdForRow = row.lesson.courseId;
      const existing = courseStats.get(courseIdForRow);

      if (!existing) {
        continue;
      }

      if (row.isCompleted) {
        existing.completedLessons += 1;
      }
    }

    return NextResponse.json({
      data: {
        lessonProgress: progressRows.map((row) => ({
          lessonId: row.lessonId,
          isCompleted: row.isCompleted,
          lastPositionSeconds: row.lastPositionSeconds,
          updatedAt: row.updatedAt,
        })),
        courseProgress: Array.from(courseStats.entries()).map(
          ([trackedCourseId, stats]) => ({
            courseId: trackedCourseId,
            totalLessons: stats.totalLessons,
            completedLessons: stats.completedLessons,
            progressPercent:
              stats.totalLessons > 0
                ? Math.round((stats.completedLessons / stats.totalLessons) * 100)
                : 0,
          }),
        ),
      },
    });
  } catch (error) {
    console.error("[progress/lesson][GET] Error:", error);
    return NextResponse.json(
      { error: "Failed to load lesson progress." },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const lessonId = String(body?.lessonId || "").trim();
    const lastPositionSeconds = Math.max(
      0,
      Number(body?.lastPositionSeconds || 0),
    );
    const isCompleted = Boolean(body?.isCompleted);
    const eventName = String(body?.eventName || "").trim();
    const progressPercent =
      typeof body?.progressPercent === "number" ? body.progressPercent : null;

    if (!lessonId) {
      return NextResponse.json(
        { error: "lessonId is required." },
        { status: 400 },
      );
    }

    const lesson = await prisma.lesson.findUnique({
      where: { id: lessonId },
      select: {
        id: true,
        title: true,
        isActive: true,
        courseId: true,
        participationPolicy: true,
        course: {
          select: {
            id: true,
            isActive: true,
            access: true,
            experience: {
              select: {
                id: true,
                slug: true,
                campaigns: {
                  select: {
                    campaignId: true,
                    campaign: {
                      select: {
                        brandId: true,
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!lesson) {
      return NextResponse.json(
        { error: "Lesson not found." },
        { status: 404 },
      );
    }

    const access = await getExperienceAccessContext(
      lesson.course.experience.slug,
      request,
    );

    if (!access) {
      return NextResponse.json(
        { error: "Experience not found." },
        { status: 404 },
      );
    }

    if ((!lesson.isActive || !lesson.course.isActive) && !access.isCreatorOwner) {
      return NextResponse.json({ error: "Lesson not found." }, { status: 404 });
    }

    if (lesson.course.access === "PRIVATE" && !access.canAccessPrivate) {
      return NextResponse.json(
        { error: "You do not have access to this lesson." },
        { status: 403 },
      );
    }

    // `ensureViewerSession`'s update branch writes any NON-NULL campaignId over
    // whatever is already stored, so passing a guessed campaign here silently
    // destroyed the visitor's real, cookie-backed UserSession.campaignId (the
    // one stamped by /api/public/scan or /api/public/campaign/[slug]) on every
    // progress ping. Two rules now apply:
    //
    //  1. If the session already has a stored campaign, pass null — never
    //     touch it. It is the trusted signal; this route is not its writer.
    //  2. Otherwise stamp only a genuinely deterministic context. With two or
    //     more eligible campaigns there is no answer, and campaignIds[0] is a
    //     guess whose order a co-sponsoring brand could influence.
    //
    // The upsert itself stays unconditional: LessonProgress.sessionId is a FK
    // to UserSession, so the row must exist before progress is written, and
    // lastSeenAt / userId linking must keep working as before.
    const storedSession = await getViewerSessionRecord(request);
    const sessionId = await ensureViewerSession({
      request,
      userId: access.viewer.userId,
      campaignId: storedSession?.campaignId
        ? null
        : resolveValidatedPublicCampaignContext({
            storedCampaignId: null,
            eligibleCampaignIds: access.campaignIds,
          }),
    });

    // Raise-only write: the stored position never decreases and a completed
    // lesson never reverts, even when a sign-in transfer or another tab writes
    // the same row at the same time. A CHECKPOINT lesson is completed only by a
    // correct answer, so watching it never marks it (earlier completions stay).
    const { completedNow, ...progress } = await raiseLessonProgress(
      prisma,
      access.viewer.userId
        ? { userId: access.viewer.userId }
        : { sessionId },
      {
        lessonId,
        lastPositionSeconds,
        isCompleted: isCompleted && lesson.participationPolicy === "LEGACY_SELF_REPORTED",
      },
    );

    // Award creator-configured completion rewards for logged-in users only.
    // Anonymous completions are rewarded later, on progress merge. Awards are
    // idempotent per (user, lesson/course) via the ledger, so retries and repeat
    // POSTs never double-award. Failures here must not block the progress save.
    // A CHECKPOINT lesson never rewards a watched video: it pays on a
    // correct checkpoint answer (the service enforces this too).
    if (
      access.viewer.userId &&
      progress.isCompleted &&
      !access.isCreatorOwner &&
      lesson.participationPolicy === "LEGACY_SELF_REPORTED"
    ) {
      try {
        await settleLessonAward({
          userId: access.viewer.userId,
          lessonId,
        });
        await settleCourseAward({
          userId: access.viewer.userId,
          courseId: lesson.courseId,
        });
      } catch (rewardError) {
        console.error(
          "[progress/lesson][POST] completion reward error:",
          rewardError,
        );
      }
    }

    const normalizedEventName = new Set([
      "lesson_started",
      "lesson_progress",
      "lesson_completed",
    ]).has(eventName)
      ? eventName
      : "";

    if (normalizedEventName && !access.isCreatorOwner) {
      // Read-only attribution, resolved from the SAME trusted signal the
      // session write above uses (`storedSession.campaignId`, validated against
      // this Experience) — never `campaigns[0]`. Reuses the already-loaded
      // session record and campaign rows; no extra query. When the context is
      // ambiguous the event is still recorded, with a null brand/campaign
      // (both columns are nullable) rather than credited to a guessed sponsor.
      const resolvedCampaignId = resolvePublicCampaignId({
        campaigns: lesson.course.experience.campaigns.map((item) => ({
          campaignId: item.campaignId,
          brandId: item.campaign.brandId,
        })),
        storedCampaignId: storedSession?.campaignId ?? null,
      });
      const resolvedCampaign =
        lesson.course.experience.campaigns.find(
          (item) => item.campaignId === resolvedCampaignId,
        ) || null;

      const credited = lesson.participationPolicy === "LEGACY_SELF_REPORTED";
      let alreadyRecorded = false;
      if (normalizedEventName === "lesson_completed" && !credited) {
        // A checkpoint lesson's video end never credits here, so its once-only rule is "this
        // learner has no completion event for the lesson yet". Anonymous events carry only the
        // session id, signed-in ones both.
        const existing = await prisma.analyticsEvent.findFirst({
          where: {
            name: "lesson_completed",
            lessonId: lesson.id,
            OR: [{ sessionId }, ...(access.viewer.userId ? [{ userId: access.viewer.userId }] : [])],
          },
          select: { id: true },
        });
        alreadyRecorded = Boolean(existing);
      }
      const recordedName = resolveLessonEventName({
        requested: normalizedEventName as LessonEventName,
        credited,
        completedNow,
        alreadyRecorded,
      });

      // The progress above is already stored; an analytics failure must not turn a saved
      // completion into a 500 that the client then retries into a downgraded event.
      try {
        await createAnalyticsEvent({
          request,
          name: recordedName,
          brandId: resolvedCampaign?.campaign.brandId || null,
          campaignId: resolvedCampaign?.campaignId || null,
          experienceId: lesson.course.experience.id,
          courseId: lesson.courseId,
          lessonId: lesson.id,
          userId: access.viewer.userId,
          sessionId,
          pagePath: `/x/${lesson.course.experience.slug}/lessons/${lesson.id}`,
          data: {
            progressPercent,
            lastPositionSeconds: progress.lastPositionSeconds,
            isCompleted: progress.isCompleted,
            // True only for the request that created the lesson credit; the event name alone is a
            // video-end report, not proof of credit.
            ...(recordedName === "lesson_completed" ? { credited: credited && completedNow } : {}),
          },
        });
      } catch (analyticsError) {
        // Ids make a lost completion event traceable and backfillable; credit and points are unaffected.
        console.error("[progress/lesson][POST] analytics event error:", {
          event: recordedName,
          lessonId: lesson.id,
          userId: access.viewer.userId,
          sessionId,
          error: analyticsError,
        });
      }
    }

    const response = NextResponse.json({
      data: {
        progress,
      },
    });

    attachSessionCookie(response, sessionId);
    return response;
  } catch (error) {
    console.error("[progress/lesson][POST] Error:", error);
    return NextResponse.json(
      { error: "Failed to save lesson progress." },
      { status: 500 },
    );
  }
}
