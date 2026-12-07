import { NextRequest, NextResponse } from "next/server";
import { getViewerContext, isExperienceVisibleToViewer } from "@/lib/experience-access";
import prisma from "@/lib/prisma";
import { resolveActiveBrandContext } from "@/lib/brand-context";

async function canDeleteComment(options: {
  viewerUserId: string;
  viewerRole?: string;
  experienceCreatorUserId: string;
  brandIds: string[];
}) {
  const { viewerUserId, viewerRole, experienceCreatorUserId, brandIds } = options;

  if (!viewerUserId) {
    return false;
  }

  // ADMIN may delete any comment globally.
  // Experience creator/owner may delete any comment on their experience.
  if (viewerRole === "ADMIN" || viewerUserId === experienceCreatorUserId) {
    return true;
  }

  // BRAND_ADMIN may only delete comments on experiences linked to a brand
  // they belong to (as ADMIN or MANAGER). This mirrors the brandIds derived
  // from the experience's campaigns — a brand_admin from an unrelated brand
  // is NOT permitted.
  if (brandIds.length === 0) {
    return false;
  }

  const active = await resolveActiveBrandContext({
    userId: viewerUserId,
    minimumRole: "MANAGER",
  });
  return Boolean(active?.membership && brandIds.includes(active.membership.brand.id));
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ postId: string; commentId: string }> },
) {
  try {
    const { postId, commentId } = await context.params;
    const viewer = await getViewerContext(request);

    if (!viewer.userId) {
      return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
    }

    const comment = await prisma.postComment.findUnique({
      where: { id: commentId },
      select: {
        postId: true,
        userId: true,
        post: {
          select: {
            experience: {
              select: {
                isActive: true,
                creator: { select: { userId: true } },
                campaigns: {
                  select: {
                    campaign: {
                      select: { brandId: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!comment || comment.postId !== postId) {
      return NextResponse.json({ error: "Comment not found." }, { status: 404 });
    }

    if (!isExperienceVisibleToViewer(comment.post.experience, viewer.userId)) {
      return NextResponse.json({ error: "Comment not found." }, { status: 404 });
    }

    const brandIds =
      comment.post.experience.campaigns
        .map((item) => item.campaign.brandId)
        .filter((id): id is string => Boolean(id));

    // The author may always remove their own comment (visibility was checked above).
    // Everyone else needs moderation rights on this experience.
    const canDelete =
      comment.userId === viewer.userId ||
      (await canDeleteComment({
        viewerUserId: viewer.userId,
        viewerRole: viewer.session?.user?.role,
        experienceCreatorUserId: comment.post.experience.creator.userId,
        brandIds,
      }));

    if (!canDelete) {
      return NextResponse.json(
        { error: "You do not have permission to delete this comment." },
        { status: 403 },
      );
    }

    await prisma.postComment.delete({ where: { id: commentId } });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[posts/[postId]/comments/[commentId]][DELETE] Error:", error);
    return NextResponse.json(
      { error: "Failed to delete comment." },
      { status: 500 },
    );
  }
}
