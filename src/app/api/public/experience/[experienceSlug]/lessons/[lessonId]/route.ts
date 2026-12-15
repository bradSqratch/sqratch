import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getExperienceAccessContext } from "@/lib/experience-access";
import { getAuthorizedLessonVideoUrl, resolveLessonVideoStorageReference } from "@/lib/lesson-video-playback";
import { mintCampaignReturnToken } from "@/lib/public-experience-entry";
import { getLearnerLessonState } from "@/lib/learning-awards";
import prisma from "@/lib/prisma";
import { attachSessionCookie, ensureViewerSession } from "@/lib/session";
import { lessonResumeNamespace, viewerTagFor } from "@/lib/viewer-binding";
import { resolveBindingViewer } from "@/lib/viewer-binding-request";

const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
};

export async function GET(
  request: NextRequest,
  context: {
    params: Promise<{ experienceSlug: string; lessonId: string }>;
  },
) {
  try {
    const { experienceSlug, lessonId } = await context.params;
    const access = await getExperienceAccessContext(experienceSlug, request);

    if (!access) {
      return NextResponse.json(
        { error: "Experience not found." },
        { status: 404 },
      );
    }

    const lesson = await prisma.lesson.findFirst({
      where: {
        id: lessonId,
        isActive: true,
        course: {
          experienceId: access.experience.id,
          isActive: true,
        },
      },
      select: {
        id: true,
        title: true,
        description: true,
        sortOrder: true,
        participationPolicy: true,
        completionPointsReward: true,
        videoSource: true,
        youtubeUrl: true,
        videoUploadUrl: true,
        videoStorageBucket: true,
        videoStoragePath: true,
        course: {
          select: {
            id: true,
            title: true,
            access: true,
            lessons: {
              where: { isActive: true },
              orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
              select: {
                id: true,
                title: true,
              },
            },
          },
        },
      },
    });

    if (!lesson) {
      return NextResponse.json({ error: "Lesson not found." }, { status: 404 });
    }

    // A guest needs a durable session before the page can save anything: the viewer tag the page
    // carries is derived from it. Minting it here (and not on the first save) means the tag never
    // changes under the page. A signed-in viewer or one with a live session mints nothing.
    let mintedSessionId: string | null = null;
    let viewerIdentity = await resolveBindingViewer(access.viewer);
    if (!viewerIdentity.userId && (!viewerIdentity.sessionId || viewerIdentity.sessionLinkedUserId)) {
      mintedSessionId = await ensureViewerSession({ request, forceNew: true });
      viewerIdentity = { sessionId: mintedSessionId };
    }

    const canAccess =
      lesson.course.access === "PUBLIC" || access.canAccessPrivate;
    const videoAssetUrl = await getAuthorizedLessonVideoUrl({
      canAccess,
      videoSource: lesson.videoSource,
      lesson,
      courseId: lesson.course.id,
      experienceSlug: access.experience.slug,
    });
    const media = canAccess
      ? lesson.videoSource === "YOUTUBE"
        ? lesson.youtubeUrl
        : videoAssetUrl && resolveLessonVideoStorageReference({
            lesson, courseId: lesson.course.id, experienceSlug: access.experience.slug,
          })
      : null;
    const namespace = media && lessonResumeNamespace(viewerIdentity, lesson.id);
    // The viewer's own claim state only; checkpoint questions and answers come from the checkpoint route.
    const claimStatus = access.viewer.userId
      ? (await getLearnerLessonState({ userId: access.viewer.userId, lessonId: lesson.id })).claimStatus
      : null;
    const lessonIndex = lesson.course.lessons.findIndex(
      (item) => item.id === lesson.id,
    );
    const previousLesson =
      lessonIndex > 0 ? lesson.course.lessons[lessonIndex - 1] : null;
    const nextLesson =
      lessonIndex >= 0 && lessonIndex < lesson.course.lessons.length - 1
        ? lesson.course.lessons[lessonIndex + 1]
        : null;

    const response = NextResponse.json(
      {
        data: {
          viewerTag: viewerTagFor(viewerIdentity),
          deviceResume: namespace ? {
            namespace,
            media: createHash("sha256").update(JSON.stringify([lesson.videoSource, media])).digest("base64url"),
          } : null,
          experience: {
            id: access.experience.id,
            slug: access.experience.slug,
            title: access.experience.title,
            description: access.experience.description,
            coverImageUrl: access.experience.coverImageUrl,
            creator: {
              id: access.experience.creator.id,
              displayName:
                access.experience.creator.displayName ||
                access.experience.creator.user.name ||
                "Creator",
              bio: access.experience.creator.bio,
              avatarUrl: access.experience.creator.avatarUrl,
            },
            campaigns: access.experience.campaigns.map((item) => ({
              id: item.campaign.id,
              name: item.campaign.name,
              brand: item.campaign.brand,
            })),
            campaignReturnToken: mintCampaignReturnToken({
              entryContext: access.entryContext,
              experienceSlug: access.experience.slug,
            }),
            isLoggedIn: access.isLoggedIn,
            hasUnlockedCampaign: access.hasUnlockedCampaign,
            isCreatorOwner: access.isCreatorOwner,
            isOwnerPreview: access.isOwnerPreview,
            canAccessPrivate: access.canAccessPrivate,
            canInteract: access.canInteract,
          },
          course: {
            id: lesson.course.id,
            title: lesson.course.title,
            access: lesson.course.access,
            // The outline is course content: gated viewers get none (matches the course route).
            lessons: canAccess ? lesson.course.lessons : [],
          },
          lesson: {
            id: lesson.id,
            title: lesson.title,
            description: lesson.description,
            participationPolicy: lesson.participationPolicy,
            completionPointsReward: lesson.completionPointsReward,
            claimStatus,
            videoSource: lesson.videoSource,
            youtubeUrl: canAccess ? lesson.youtubeUrl : null,
            videoAssetUrl,
          },
          previousLesson,
          nextLesson,
          canAccess,
        },
      },
      {
        headers: PRIVATE_NO_STORE_HEADERS,
      },
    );
    if (mintedSessionId) attachSessionCookie(response, mintedSessionId);
    return response;
  } catch (error) {
    console.error(
      "[public/experience/[experienceSlug]/lessons/[lessonId]] Error:",
      error,
    );
    return NextResponse.json(
      { error: "Failed to load lesson." },
      { status: 500 },
    );
  }
}
