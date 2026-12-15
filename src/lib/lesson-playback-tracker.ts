/**
 * Framework-free playback rules shared by the YouTube and uploaded-video players, so both behave
 * the same and the rules can be tested with a fake clock.
 *
 * - `lesson_started` is requested once, only when the viewer actually plays.
 * - Reaching the completion threshold (or the end) requests a completion once; the request is
 *   only treated as sent after the server confirms it (`confirmed`).
 * - After that, ticks, pauses and the end keep saving the playhead as ordinary progress. They
 *   never request another completion, so credit, events and rewards are untouched.
 */
import { formatDuration } from "./format-duration";

export const COMPLETION_THRESHOLD = 0.95;
export const PROGRESS_INTERVAL_MS = 15000;
/** A resume point this close to the end restarts the lesson instead. */
export const RESUME_END_MARGIN_SECONDS = 5;

export type TrackerSave = {
  kind: "started" | "progress" | "completed";
  eventName: "lesson_started" | "lesson_progress" | "lesson_completed";
  seconds: number;
  duration?: number;
  isCompleted: boolean;
};

type PlaybackProgress = {
  lessonId: string;
  lastPositionSeconds: number;
  isCompleted: boolean;
  updatedAt: string;
};

export function mergePlaybackProgress(previous: PlaybackProgress | undefined, incoming: PlaybackProgress): PlaybackProgress {
  if (!previous || previous.lessonId !== incoming.lessonId) return incoming;
  // A background completion can finish ahead of an earlier start or progress response.
  return {
    lessonId: incoming.lessonId,
    lastPositionSeconds: Math.max(previous.lastPositionSeconds, incoming.lastPositionSeconds),
    isCompleted: previous.isCompleted || incoming.isCompleted,
    updatedAt: previous.updatedAt > incoming.updatedAt ? previous.updatedAt : incoming.updatedAt,
  };
}

export function createPlaybackTracker(deps: {
  enqueue: (save: TrackerSave) => void;
  now: () => number;
}) {
  let startedRequested = false;
  let completionSent = false;
  let completionRequested = false;
  let lastProgressAt = 0;

  const requestCompletion = (seconds: number, duration: number) => {
    if (completionSent || completionRequested) return false;
    completionRequested = true;
    deps.enqueue({ kind: "completed", eventName: "lesson_completed", seconds, duration, isCompleted: true });
    return true;
  };

  const saveProgress = (seconds: number, duration?: number) =>
    deps.enqueue({ kind: "progress", eventName: "lesson_progress", seconds, duration, isCompleted: false });

  return {
    reset() {
      startedRequested = false;
      completionSent = false;
      completionRequested = false;
      lastProgressAt = 0;
    },
    /** The viewer pressed play. Never called for cueing, seeking or a ready player. */
    playing(seconds: number, duration?: number) {
      if (startedRequested) return;
      startedRequested = true;
      deps.enqueue({ kind: "started", eventName: "lesson_started", seconds, duration, isCompleted: false });
    },
    /** A periodic tick or a pause (`force`). */
    tick(seconds: number, duration: number, force = false) {
      if (!startedRequested) return;
      const now = deps.now();
      const percent = duration > 0 ? seconds / duration : 0;
      if (percent >= COMPLETION_THRESHOLD && requestCompletion(seconds, duration)) {
        lastProgressAt = now;
        return;
      }
      if (!force && now - lastProgressAt < PROGRESS_INTERVAL_MS) return;
      lastProgressAt = now;
      saveProgress(seconds, duration);
    },
    /** The video finished. The final playhead is saved even after the completion was confirmed. */
    ended(duration: number) {
      if (!startedRequested || !Number.isFinite(duration) || duration <= 0) return;
      lastProgressAt = deps.now();
      if (requestCompletion(duration, duration)) return;
      saveProgress(duration, duration);
    },
    /** The server already shows this lesson credited, or just confirmed the completion. */
    confirmed() {
      completionSent = true;
    },
    /** The completion request was abandoned; a later tick or the end may ask again. */
    completionFailed() {
      completionRequested = false;
    },
    /** The viewer retried by hand: the request is outstanding again. */
    retrying() {
      completionRequested = true;
    },
    state() {
      return { startedRequested, completionSent, completionRequested };
    },
  };
}

/**
 * Where playback should be cued. A completed lesson, a missing position, or a position within
 * `RESUME_END_MARGIN_SECONDS` of the end opens from the beginning. `offer` says whether to show
 * the Resume / Start over choice.
 */
export function resolveResumeStart(input: {
  lastPositionSeconds: number | null | undefined;
  isCompleted: boolean;
  durationSeconds?: number | null;
}): { startSeconds: number; offer: boolean } {
  const last = Math.floor(Number(input.lastPositionSeconds) || 0);
  if (input.isCompleted || last <= 0) return { startSeconds: 0, offer: false };
  const duration = Number(input.durationSeconds) || 0;
  if (duration > 0 && last >= duration - RESUME_END_MARGIN_SECONDS) return { startSeconds: 0, offer: false };
  return { startSeconds: last, offer: true };
}

export function formatPlaybackTime(totalSeconds: number) {
  return formatDuration(totalSeconds);
}
