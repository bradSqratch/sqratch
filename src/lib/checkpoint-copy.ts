/**
 * Pure copy and validation helpers for lesson checkpoints (creator authoring,
 * learner flow). Kept free of React and of any answer data: nothing here ever
 * receives or returns the correct option.
 */

export type ParticipationPolicy = "LEGACY_SELF_REPORTED" | "CHECKPOINT";
export type ClaimStatus = "PENDING_REVIEW" | "GRANTED" | "DECLINED" | "SUPERSEDED";
export type CheckpointResultCode =
  | "CORRECT"
  | "INCORRECT"
  | "ALREADY_QUALIFIED"
  | "RATE_LIMITED"
  | "CHECKPOINT_CHANGED";

export const CHECKPOINT_MIN_OPTIONS = 2;
export const CHECKPOINT_MAX_OPTIONS = 6;
export const CHECKPOINT_ATTEMPT_LIMIT_TEXT = "3 attempts every 10 minutes";

export function formatPoints(points: number) {
  return `${points} ${points === 1 ? "point" : "points"}`;
}

/**
 * The line that tells a learner how this lesson's reward is earned. Legacy
 * lessons only promise a reward for finishing: completion there is self-reported progress.
 * Owners and zero-reward lessons get no promise.
 */
export function lessonRewardLine(input: {
  policy: ParticipationPolicy;
  points: number;
  isOwner: boolean;
}): string | null {
  if (input.isOwner || !Number.isFinite(input.points) || input.points <= 0) return null;
  return input.policy === "CHECKPOINT"
    ? `Answer the checkpoint to earn ${formatPoints(input.points)}`
    : `Finish this lesson to earn ${formatPoints(input.points)}`;
}

/** The course-level reward, shown before the learner starts. Null when the course pays nothing. */
export function courseRewardLine(input: { points: number; isOwner: boolean }): string | null {
  if (input.isOwner || !Number.isFinite(input.points) || input.points <= 0) return null;
  return `Finish this course to earn ${formatPoints(input.points)}`;
}

/** Status text for an existing legacy-reward claim; null when nothing needs saying. */
export function claimStatusMessage(status: ClaimStatus | null | undefined, points: number): string | null {
  // A claim on a lesson that pays nothing right now has no reward to promise.
  if (status === "PENDING_REVIEW") return points > 0 ? "Reward under review" : null;
  if (status === "DECLINED") {
    return "Your earlier completion was reviewed. Answer the checkpoint to earn the reward.";
  }
  return null;
}

export function formatRetryAt(retryAt: string | undefined, locale?: string): string | null {
  if (!retryAt) return null;
  const date = new Date(retryAt);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(date);
}

export type CheckpointFeedback = {
  tone: "success" | "info" | "warning" | "error";
  text: string;
  /** The question changed under the learner: the client should reload it. */
  reload?: boolean;
};

export function checkpointFeedback(input: {
  result: CheckpointResultCode;
  retryAt?: string;
  pointsAwarded?: number;
  isOwner?: boolean;
  locale?: string;
}): CheckpointFeedback {
  switch (input.result) {
    case "CORRECT": {
      if (input.isOwner) {
        return { tone: "success", text: "Correct. Owners do not earn points on their own lessons." };
      }
      return {
        tone: "success",
        text:
          input.pointsAwarded && input.pointsAwarded > 0
            ? `Correct! You earned ${formatPoints(input.pointsAwarded)}.`
            : "Correct! You have completed this checkpoint.",
      };
    }
    case "INCORRECT":
      return {
        tone: "warning",
        text: `Not quite. You can make ${CHECKPOINT_ATTEMPT_LIMIT_TEXT}. Try again.`,
      };
    case "RATE_LIMITED": {
      const time = formatRetryAt(input.retryAt, input.locale);
      return {
        tone: "error",
        text: time
          ? `Too many attempts. Try again after ${time}.`
          : "Too many attempts. Please try again in a few minutes.",
      };
    }
    case "CHECKPOINT_CHANGED":
      return {
        tone: "info",
        text: "The creator updated this question. Reloading the new question.",
        reload: true,
      };
    case "ALREADY_QUALIFIED":
      return { tone: "info", text: "You have already answered this checkpoint correctly." };
  }
}

// ---------------------------------------------------------------- creator

export type CheckpointDraft = {
  prompt: string;
  options: string[];
  correctOptionIndex: number | null;
};

export const emptyCheckpointDraft: CheckpointDraft = {
  prompt: "",
  options: ["", ""],
  correctOptionIndex: null,
};

export function validateCheckpointDraft(draft: CheckpointDraft): string | null {
  if (!draft.prompt.trim()) return "Write the question learners will answer.";
  if (draft.options.length < CHECKPOINT_MIN_OPTIONS) return "Add at least 2 answer options.";
  if (draft.options.length > CHECKPOINT_MAX_OPTIONS) return "Use at most 6 answer options.";
  if (draft.options.some((option) => !option.trim())) return "Fill in every answer option or remove the empty ones.";
  const unique = new Set(draft.options.map((option) => option.trim().toLowerCase()));
  if (unique.size !== draft.options.length) return "Answer options must be different from each other.";
  if (
    draft.correctOptionIndex === null ||
    draft.correctOptionIndex < 0 ||
    draft.correctOptionIndex >= draft.options.length
  ) {
    return "Choose which option is the correct answer.";
  }
  return null;
}

/** Body for the publish POST: trimmed, index kept in range. */
export function buildPublishBody(draft: CheckpointDraft) {
  return {
    prompt: draft.prompt.trim(),
    options: draft.options.map((option) => option.trim()),
    correctOptionIndex: draft.correctOptionIndex as number,
  };
}

export function policyStatusLine(input: {
  policy: ParticipationPolicy;
  publishedVersion: number | null;
}): string {
  if (input.policy === "CHECKPOINT") {
    return `Rewards for this lesson are checkpoint-based${input.publishedVersion ? ` (version ${input.publishedVersion} is live)` : ""}. Learners earn points only by answering the checkpoint correctly.`;
  }
  return input.publishedVersion
    ? `Version ${input.publishedVersion} is published but not active. Learners still earn this lesson's reward by finishing it, until you switch this lesson to checkpoint rewards.`
    : "This lesson uses the original rewards: learners earn points by finishing the lesson. No checkpoint is published yet.";
}

export const PUBLISH_WARNING =
  "Publishing creates a new version that cannot be edited afterwards. To change it later you publish a newer version, which replaces this one for learners.";

export const LEARNER_EXPLANATION =
  "Learners see the question and the options after the video. Points are granted only after a correct answer, never for watching or finishing the video.";

export const SWITCH_CONFIRM_TITLE = "Switch this lesson to checkpoint rewards?";

/** Plain-language consequences shown in the one-way switch confirmation. */
export function switchConfirmLines(rewardPoints: number): string[] {
  const lines = [
    "This is one-way. You cannot switch this lesson back to finish-to-earn rewards.",
    "From now on learners earn points only by answering the checkpoint correctly. Finishing the video no longer earns anything.",
    "Learners who already marked this lesson complete but were never paid go to a review queue for an administrator to grant or decline. Nothing is paid automatically.",
    "Learners who were already paid keep their points. Earlier completions stay completed and still count toward the course.",
  ];
  if (rewardPoints > 0) {
    lines.push(`This lesson's reward is ${formatPoints(rewardPoints)}.`);
  } else {
    lines.push(
      "This lesson's own reward is 0 points. New learners must answer the checkpoint for this lesson to count toward the course reward.",
    );
  }
  return lines;
}

// ------------------------------------------------------------------ admin

export const CLAIM_STATUS_LABEL: Record<ClaimStatus, string> = {
  PENDING_REVIEW: "Pending review",
  GRANTED: "Granted",
  DECLINED: "Declined",
  SUPERSEDED: "Superseded",
};

export function formatClaimDate(value: string | null | undefined, locale?: string): string {
  if (!value) return "Date not recorded";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date not recorded";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export function claimDecisionSummary(input: {
  decision: "GRANT" | "DECLINE";
  learnerName: string;
  lessonTitle: string;
  points: number;
}): string {
  return input.decision === "GRANT"
    ? `${formatPoints(input.points)} will be paid to ${input.learnerName} for "${input.lessonTitle}". This creates a points ledger entry and cannot be undone.`
    : `${input.learnerName} will not be paid for "${input.lessonTitle}". They can still earn the reward by answering the checkpoint. The reason is recorded in the audit log.`;
}
