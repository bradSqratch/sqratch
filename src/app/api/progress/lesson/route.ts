import type { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import {
  createAnalyticsEvent,
  getExperienceAccessContext,
  getViewerContext,
  resolvePublicCampaignId,
} from "@/lib/experience-access";
import { getViewerSessionRecord } from "@/lib/session";
import { resolveValidatedPublicCampaignContext } from "@/lib/campaign-context";
import { lockPlaybackAnalytics, raiseLessonProgress, resolveLessonEventName, type LessonEventName } from "@/lib/lesson-progress";
import { lockLessonShared, settleCourseAward, settleLessonAward } from "@/lib/learning-awards";
import { checkViewerTag, viewerRejectionBody, viewerTagFor } from "@/lib/viewer-binding";
import { resolveBindingViewer } from "@/lib/viewer-binding-request";

const NO_STORE = { "Cache-Control": "private, no-store" };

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
    const viewerTag = viewerTagFor(await resolveBindingViewer(viewer));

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
        return NextResponse.json({ data: { viewerTag, lessonProgress: [], courseProgress: [] } }, { headers: NO_STORE });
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
        return NextResponse.json({ data: { viewerTag, lessonProgress: [], courseProgress: [] } }, { headers: NO_STORE });
      }

      courseIds = [lesson.courseId];
    }

    if (lessonIds.length === 0) {
      return NextResponse.json({
        data: {
          lessonProgress: [],
          courseProgress: [],
          viewerTag,
        },
      }, { headers: NO_STORE });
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
        // Lets the page discard a result that belongs to a different viewer than the one it opened for.
        viewerTag,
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
    }, { headers: NO_STORE });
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

    const { userId } = access.viewer;
    const browserSession = await getViewerSessionRecord(request);
    const storedSession = browserSession && (!userId || !browserSession.userId || browserSession.userId === userId)
      ? browserSession
      : null;
    const sessionId = storedSession?.id ?? null;
    const viewerCheck = checkViewerTag(body?.viewerTag, { userId, sessionId, sessionLinkedUserId: storedSession?.userId });
    if (!viewerCheck.ok) {
      return NextResponse.json(viewerRejectionBody(viewerCheck.code), { status: 409, headers: NO_STORE });
    }

    if (lesson.course.access === "PRIVATE" && !access.canAccessPrivate) {
      return NextResponse.json(
        { error: "You do not have access to this lesson." },
        { status: 403 },
      );
    }

    // A lesson save does not relink the browser session or refresh its cookie: a response
    // already in flight could arrive after the browser has switched to another viewer.
    const saved = await prisma.$transaction(async (tx) => {
      // A creator can switch a lesson to checkpoints during a save. Hold the same
      // lesson lock as award settlement and read the policy before granting progress credit.
      await lockLessonShared(tx, { lessonId });
      const currentLesson = await tx.lesson.findUnique({
        where: { id: lessonId },
        select: { participationPolicy: true },
      });
      if (!currentLesson) return null;
      const update = {
        lessonId,
        lastPositionSeconds,
        isCompleted: isCompleted && currentLesson.participationPolicy === "LEGACY_SELF_REPORTED",
      };
      if (userId) {
        return { row: await raiseLessonProgress(tx, { userId }, update), policy: currentLesson.participationPolicy };
      }
      if (!sessionId) return null;

      // Lock the exact guest session through commit. A deleted or relinked session cannot be
      // recreated by a late save. Only stamp a campaign when no other entry already set one.
      const session = await tx.userSession.updateMany({
        where: { id: sessionId, userId: storedSession?.userId ?? null },
        data: { lastSeenAt: new Date() },
      });
      if (!session.count) return null;
      const context = {
        campaignId: storedSession?.campaignId
          ? null
          : resolveValidatedPublicCampaignContext({
              storedCampaignId: null,
              eligibleCampaignIds: access.campaignIds,
            }),
      };
      if (context.campaignId) await tx.userSession.updateMany({ where: { id: sessionId, campaignId: null }, data: context });
      return { row: await raiseLessonProgress(tx, { sessionId }, update), policy: currentLesson.participationPolicy };
    });

    if (!saved) {
      return NextResponse.json(viewerRejectionBody("VIEWER_CHANGED"), { status: 409, headers: NO_STORE });
    }
    const { completedNow, ...progress } = saved.row;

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
      saved.policy === "LEGACY_SELF_REPORTED"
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

      const credited = saved.policy === "LEGACY_SELF_REPORTED";
      const deduplicateVideoEnd = normalizedEventName === "lesson_completed" && !credited;
      const recordEvent = async (db: typeof prisma | Prisma.TransactionClient) => {
        // Session membership can change without moving historical analytics. Only the
        // authenticated member's own events, or this guest's anonymous events, count.
        const alreadyRecorded = deduplicateVideoEnd && Boolean(await db.analyticsEvent.findFirst({
          where: {
            name: "lesson_completed",
            lessonId: lesson.id,
            ...(userId ? { userId } : { sessionId, userId: null }),
          },
          select: { id: true },
        }));
        const recordedName = resolveLessonEventName({
          requested: normalizedEventName as LessonEventName,
          credited,
          completedNow,
          alreadyRecorded,
        });
        await createAnalyticsEvent({
          request,
          name: recordedName,
          brandId: resolvedCampaign?.campaign.brandId || null,
          campaignId: resolvedCampaign?.campaignId || null,
          experienceId: lesson.course.experience.id,
          courseId: lesson.courseId,
          lessonId: lesson.id,
          userId,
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
        }, db);
      };

      // A tracking failure cannot undo stored progress. Serialize the read and insert only
      // for checkpoint video-end events, which do not have an atomic progress credit to dedupe on.
      try {
        if (deduplicateVideoEnd) {
          await prisma.$transaction(async (tx) => {
            if (userId) await lockPlaybackAnalytics(tx, { userId }, lessonId);
            else if (sessionId) await lockPlaybackAnalytics(tx, { sessionId }, lessonId);
            await recordEvent(tx);
          });
        } else {
          await recordEvent(prisma);
        }
      } catch (analyticsError) {
        // Ids make a lost completion event traceable and backfillable; credit and points are unaffected.
        console.error("[progress/lesson][POST] analytics event error:", {
          event: normalizedEventName,
          lessonId: lesson.id,
          userId,
          sessionId,
          error: analyticsError,
        });
      }
    }

    return NextResponse.json({ data: { progress } }, { headers: NO_STORE });
  } catch (error) {
    console.error("[progress/lesson][POST] Error:", error);
    return NextResponse.json(
      { error: "Failed to save lesson progress." },
      { status: 500 },
    );
  }
}
