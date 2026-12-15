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

export type CourseLessonCounts = {
  participationPolicy?: "LEGACY_SELF_REPORTED" | "CHECKPOINT";
  /** Active product attachments, from a relation `_count` loaded with the lesson list. */
  productCount: number;
};

export type CourseContentSummary = {
  productCount: number;
  checkpointCount: number;
  productsLabel: string;
  checkpointsLabel: string;
};

/** Per-course totals from lesson rows already loaded for the whole page (no extra queries). */
export function summarizeCourseContent(
  lessons: readonly CourseLessonCounts[],
): CourseContentSummary {
  const productCount = lessons.reduce(
    (total, lesson) => total + Math.max(0, lesson.productCount || 0),
    0,
  );
  const checkpointCount = lessons.filter(
    (lesson) => lesson.participationPolicy === "CHECKPOINT",
  ).length;

  return {
    productCount,
    checkpointCount,
    productsLabel: plural(productCount, "product"),
    checkpointsLabel: plural(checkpointCount, "checkpoint"),
  };
}
