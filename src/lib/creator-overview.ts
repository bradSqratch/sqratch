import type { PrismaClient } from "@prisma/client";

type CreatorOverviewDb = Pick<
  PrismaClient,
  "experience" | "question" | "analyticsEvent"
>;

export type CreatorOverviewCards = {
  experiencesCount: number;
  draftsCount: number;
  draftsWithCampaignsCount: number;
  unansweredQACount: number;
  views: number;
};

export async function getCreatorOverviewCards(
  db: CreatorOverviewDb,
  creatorProfileId: string,
): Promise<CreatorOverviewCards> {
  const experienceIds = (
    await db.experience.findMany({
      where: { creatorId: creatorProfileId },
      select: { id: true },
    })
  ).map((experience) => experience.id);

  const [
    experiencesCount,
    draftsCount,
    draftsWithCampaignsCount,
    unansweredQACount,
    views,
  ] = await Promise.all([
    db.experience.count({
      where: { creatorId: creatorProfileId },
    }),
    db.experience.count({
      where: { creatorId: creatorProfileId, isActive: false },
    }),
    db.experience.count({
      where: {
        creatorId: creatorProfileId,
        isActive: false,
        campaigns: { some: {} },
      },
    }),
    db.question.count({
      where: {
        experience: { creatorId: creatorProfileId },
        status: "OPEN",
      },
    }),
    experienceIds.length
      ? db.analyticsEvent.count({
          where: {
            name: "experience_view",
            experienceId: { in: experienceIds },
          },
        })
      : Promise.resolve(0),
  ]);

  return {
    experiencesCount,
    draftsCount,
    draftsWithCampaignsCount,
    unansweredQACount,
    views,
  };
}
