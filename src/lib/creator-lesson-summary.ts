export type LessonSummaryInput = {
  completionPointsReward: number;
  participationPolicy?: "LEGACY_SELF_REPORTED" | "CHECKPOINT";
  productLinks: readonly unknown[];
};

export type LessonSummary = {
  accessLabel: "Public" | "Private";
  pointsLabel: string;
  productsLabel: string;
  checkpoint: boolean;
  checkpointLabel: "Checkpoint" | "Standard";
};

function plural(count: number, singular: string) {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

/** Read-only summary of an already-loaded lesson; lessons inherit the course's access. */
export function summarizeLesson(
  lesson: LessonSummaryInput,
  courseAccess: "PUBLIC" | "PRIVATE",
): LessonSummary {
  const checkpoint = lesson.participationPolicy === "CHECKPOINT";

  return {
    accessLabel: courseAccess === "PRIVATE" ? "Private" : "Public",
    pointsLabel: plural(lesson.completionPointsReward, "point"),
    productsLabel: plural(lesson.productLinks.length, "product"),
    checkpoint,
    checkpointLabel: checkpoint ? "Checkpoint" : "Standard",
  };
}
