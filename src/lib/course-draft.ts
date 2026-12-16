// Pure helpers for the creator courses editor: a course row's editable draft, the
// "is it dirty" check, and the saved-value summary shown on each course card.

export type CourseAccess = "PUBLIC" | "PRIVATE";

export type CourseDraft = {
  id: string;
  title: string;
  description: string;
  access: CourseAccess;
  sortOrder: number;
  completionPointsReward: number;
};

type CourseSavedValues = {
  id: string;
  title: string;
  description: string | null;
  access: CourseAccess;
  sortOrder: number;
  completionPointsReward: number;
};

/** The draft a row starts from (and resets to) for a loaded course. */
export function courseDraftFromSaved(course: CourseSavedValues): CourseDraft {
  return {
    id: course.id,
    title: course.title,
    description: course.description || "",
    access: course.access,
    sortOrder: course.sortOrder,
    completionPointsReward: course.completionPointsReward,
  };
}

/** Compare by value, never by object identity: a reload recreates every object. */
export function courseDraftsEqual(a: CourseDraft, b: CourseDraft) {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.description === b.description &&
    a.access === b.access &&
    a.sortOrder === b.sortOrder &&
    a.completionPointsReward === b.completionPointsReward
  );
}

export function isCourseDraftDirty(draft: CourseDraft, saved: CourseDraft) {
  return !courseDraftsEqual(draft, saved);
}

/** Saved-value summary for a course card, from loaded data only. */
export function summarizeCourse(course: {
  access: CourseAccess;
  completionPointsReward: number;
  lessons: readonly unknown[];
}) {
  const lessonCount = course.lessons.length;
  const points = course.completionPointsReward;

  return {
    accessLabel: course.access === "PRIVATE" ? "Private" : "Public",
    pointsLabel:
      points > 0
        ? `${points} ${points === 1 ? "point" : "points"} on completion`
        : "No completion points",
    lessonCountLabel: `${lessonCount} ${lessonCount === 1 ? "lesson" : "lessons"}`,
  };
}
