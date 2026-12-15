import { NextRequest, NextResponse } from "next/server";
import { getCreatorContext } from "@/lib/creator-auth";
import prisma from "@/lib/prisma";
import { deleteFileFromStorage } from "@/lib/storage-upload";
import { settleClaimedAssets } from "@/lib/staged-assets";
import { deleteCourseReleasingVideos } from "@/lib/lesson-video-lifecycle";
import { parseRewardPoints } from "@/lib/reward-points-input";

export async function GET(request: NextRequest) {
  try {
    const creator = await getCreatorContext();

    if (!creator) {
      return NextResponse.json(
        { error: "Creator access required." },
        { status: 403 },
      );
    }

    const experienceId = request.nextUrl.searchParams.get("experienceId");
    const courseId = request.nextUrl.searchParams.get("courseId");

    if (courseId) {
      const course = await prisma.course.findFirst({
        where: {
          id: courseId,
          experience: {
            creator: {
              userId: creator.userId,
            },
          },
        },
        select: {
          id: true,
          title: true,
          description: true,
          access: true,
          sortOrder: true,
          completionPointsReward: true,
          experience: {
            select: {
              id: true,
              title: true,
              slug: true,
            },
          },
        },
      });

      if (!course) {
        return NextResponse.json({ error: "Course not found." }, { status: 404 });
      }

      return NextResponse.json({ data: course });
    }

    if (!experienceId) {
      return NextResponse.json(
        { error: "experienceId is required." },
        { status: 400 },
      );
    }

    const experience = await prisma.experience.findFirst({
      where: {
        id: experienceId,
        creator: {
          userId: creator.userId,
        },
      },
      select: {
        id: true,
        title: true,
        slug: true,
      },
    });

    if (!experience) {
      return NextResponse.json(
        { error: "Experience not found." },
        { status: 404 },
      );
    }

    const courses = await prisma.course.findMany({
      where: {
        experienceId: experience.id,
      },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        title: true,
        description: true,
        access: true,
        sortOrder: true,
        completionPointsReward: true,
        lessons: {
          where: { isActive: true },
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
          select: {
            id: true,
            title: true,
            description: true,
            videoSource: true,
            participationPolicy: true,
            // One aggregated relation count for the whole page: no per-course query.
            _count: {
              select: { campaignProducts: { where: { isActive: true } } },
            },
          },
        },
      },
    });

    return NextResponse.json({
      data: {
        experience,
        courses: courses.map((course) => ({
          ...course,
          lessons: course.lessons.map(({ _count, ...lesson }) => ({
            ...lesson,
            productCount: _count.campaignProducts,
          })),
        })),
      },
    });
  } catch (error) {
    console.error("[creator/courses][GET] Error:", error);
    return NextResponse.json(
      { error: "Failed to load creator courses." },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const creator = await getCreatorContext();

    if (!creator) {
      return NextResponse.json(
        { error: "Creator access required." },
        { status: 403 },
      );
    }

    const body = await request.json();
    const experienceId = String(body?.experienceId || "").trim();
    const title = String(body?.title || "").trim();
    const description = String(body?.description || "").trim();
    const access = String(body?.access || "PUBLIC").trim().toUpperCase();
    const sortOrder = Number(body?.sortOrder || 0);
    const reward = parseRewardPoints(
      body?.completionPointsReward,
      "Course completion points",
    );

    if (!experienceId || !title) {
      return NextResponse.json(
        { error: "experienceId and title are required." },
        { status: 400 },
      );
    }

    if (!reward.ok) {
      return NextResponse.json({ error: reward.error }, { status: 400 });
    }

    const experience = await prisma.experience.findFirst({
      where: {
        id: experienceId,
        creator: {
          userId: creator.userId,
        },
      },
      select: { id: true },
    });

    if (!experience) {
      return NextResponse.json(
        { error: "Experience not found." },
        { status: 404 },
      );
    }

    const course = await prisma.course.create({
      data: {
        experienceId: experience.id,
        title,
        description: description || null,
        access: access === "PRIVATE" ? "PRIVATE" : "PUBLIC",
        sortOrder: Number.isFinite(sortOrder) ? sortOrder : 0,
        completionPointsReward: reward.value,
      },
      select: {
        id: true,
        title: true,
        description: true,
        access: true,
        sortOrder: true,
        completionPointsReward: true,
      },
    });

    return NextResponse.json({ data: course }, { status: 201 });
  } catch (error) {
    console.error("[creator/courses][POST] Error:", error);
    return NextResponse.json(
      { error: "Failed to create course." },
      { status: 500 },
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const creator = await getCreatorContext();

    if (!creator) {
      return NextResponse.json(
        { error: "Creator access required." },
        { status: 403 },
      );
    }

    const body = await request.json();
    const id = String(body?.id || "").trim();
    const title = String(body?.title || "").trim();
    const description = String(body?.description || "").trim();
    const access = String(body?.access || "PUBLIC").trim().toUpperCase();
    const sortOrder = Number(body?.sortOrder || 0);
    const reward = parseRewardPoints(
      body?.completionPointsReward,
      "Course completion points",
    );

    if (!id || !title) {
      return NextResponse.json(
        { error: "Course id and title are required." },
        { status: 400 },
      );
    }

    if (!reward.ok) {
      return NextResponse.json({ error: reward.error }, { status: 400 });
    }

    const existing = await prisma.course.findFirst({
      where: {
        id,
        experience: {
          creator: {
            userId: creator.userId,
          },
        },
      },
      select: { id: true },
    });

    if (!existing) {
      return NextResponse.json({ error: "Course not found." }, { status: 404 });
    }

    const course = await prisma.course.update({
      where: { id: existing.id },
      data: {
        title,
        description: description || null,
        access: access === "PRIVATE" ? "PRIVATE" : "PUBLIC",
        sortOrder: Number.isFinite(sortOrder) ? sortOrder : 0,
        completionPointsReward: reward.value,
      },
      select: {
        id: true,
        title: true,
        description: true,
        access: true,
        sortOrder: true,
        completionPointsReward: true,
      },
    });

    return NextResponse.json({ data: course });
  } catch (error) {
    console.error("[creator/courses][PATCH] Error:", error);
    return NextResponse.json(
      { error: "Failed to update course." },
      { status: 500 },
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const creator = await getCreatorContext();

    if (!creator) {
      return NextResponse.json(
        { error: "Creator access required." },
        { status: 403 },
      );
    }

    const body = await request.json().catch(() => null);
    const id = String(body?.id || "").trim();

    if (!id) {
      return NextResponse.json(
        { error: "Course id is required." },
        { status: 400 },
      );
    }

    const course = await prisma.course.findFirst({
      where: {
        id,
        experience: {
          creator: {
            userId: creator.userId,
          },
        },
      },
      select: {
        id: true,
        lessons: {
          select: {
            id: true,
            courseId: true,
            videoUploadUrl: true,
            videoStorageBucket: true,
            videoStoragePath: true,
            course: {
              select: {
                experience: {
                  select: {
                    slug: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!course) {
      return NextResponse.json({ error: "Course not found." }, { status: 404 });
    }

    const claimedIds = await deleteCourseReleasingVideos(prisma, {
      courseId: course.id,
      experienceSlug: course.lessons[0]?.course.experience.slug ?? "",
      ownerUserId: creator.userId,
    });

    await settleClaimedAssets(prisma, claimedIds, deleteFileFromStorage).catch(() =>
      console.error("[creator/courses][DELETE] Deferred lesson video cleanup."),
    );

    return NextResponse.json({ data: { id: course.id } });
  } catch (error) {
    console.error("[creator/courses][DELETE] Error:", error);
    return NextResponse.json(
      { error: "Failed to delete course." },
      { status: 500 },
    );
  }
}
