/**
 * Which sections of the learner home are worth showing. Pure: a section that would only say
 * "nothing here yet" is hidden, and a brand-new learner sees one instruction instead of three
 * empty cards.
 */
export type LearnerHomeInput = {
  hasResume: boolean;
  unlockedExperienceCount: number;
  recentActivityCount: number;
};

export type LearnerHomeSections = {
  showResume: boolean;
  showExperiences: boolean;
  showActivity: boolean;
  /** Nothing unlocked, nothing to resume and no activity: show the single "how to start" card. */
  showFirstVisit: boolean;
};

export function learnerHomeSections(input: LearnerHomeInput): LearnerHomeSections {
  const showExperiences = input.unlockedExperienceCount > 0;
  const showActivity = input.recentActivityCount > 0;
  return {
    showResume: input.hasResume,
    showExperiences,
    showActivity,
    showFirstVisit: !input.hasResume && !showExperiences && !showActivity,
  };
}
