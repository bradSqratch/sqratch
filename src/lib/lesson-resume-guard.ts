/**
 * Re-evaluates the Resume decision for a YouTube lesson when its duration becomes available.
 *
 * The embedded player can be ready before it knows the video length (`getDuration()` is 0). The
 * Resume / Start over choice and the cue position were then decided without the end margin, so a
 * viewer saved at 96s of a 100s video was offered Resume at 96s. This guard keeps asking, a bounded
 * number of times, and applies the same rule as `resolveResumeStart` as soon as the duration is
 * trustworthy. It never starts playback and gives up for good once the viewer has acted.
 */
import { resolveResumeStart } from "@/lib/lesson-playback-tracker";

export type ResumeGuardDeps = {
  /** Saved position and completion, read at evaluation time (they may arrive after the player). */
  getSaved: () => { lastPositionSeconds: number; isCompleted: boolean };
  getDuration: () => number;
  getCurrentTime?: () => number;
  /** The position the player was cued at when it was created (0 when it was cued at the start). */
  cuedAtSeconds: number;
  /** Re-cue without playing. */
  cueAt: (seconds: number) => void;
  setOffer: (offer: { seconds: number } | null) => void;
  /** Returns a cancel function. */
  schedule: (run: () => void, delayMs: number) => () => void;
  intervalMs?: number;
  maxAttempts?: number;
};

export const RESUME_GUARD_INTERVAL_MS = 500;
export const RESUME_GUARD_MAX_ATTEMPTS = 20;

/** A duration is trustworthy only when it is a finite number above zero. */
export const isTrustedDuration = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

export function createResumeGuard(deps: ResumeGuardDeps) {
  const intervalMs = deps.intervalMs ?? RESUME_GUARD_INTERVAL_MS;
  const maxAttempts = deps.maxAttempts ?? RESUME_GUARD_MAX_ATTEMPTS;
  let attempts = 0;
  let done = false;
  let cancelTimer: (() => void) | null = null;

  const stop = () => {
    done = true;
    cancelTimer?.();
    cancelTimer = null;
  };

  function applyPlan(durationSeconds: number | null) {
    const saved = deps.getSaved();
    const plan = resolveResumeStart({ ...saved, durationSeconds });
    if (deps.cuedAtSeconds !== plan.startSeconds) deps.cueAt(plan.startSeconds);
    deps.setOffer(plan.offer ? { seconds: plan.startSeconds } : null);
  }

  /** The viewer already sought away from where the player was cued: leave their position alone. */
  const viewerMoved = () => {
    if (!deps.getCurrentTime) return false;
    const now = deps.getCurrentTime();
    return Number.isFinite(now) && Math.abs(now - deps.cuedAtSeconds) > 1.5;
  };

  function evaluate() {
    if (done) return true;
    const duration = deps.getDuration();
    if (!isTrustedDuration(duration)) return false;
    if (!viewerMoved()) applyPlan(duration);
    stop();
    return true;
  }

  function poll() {
    if (evaluate() || attempts >= maxAttempts) return;
    attempts += 1;
    cancelTimer = deps.schedule(() => {
      cancelTimer = null;
      poll();
    }, intervalMs);
  }

  return {
    /** Leave the player at zero until the end margin can be evaluated. */
    start() {
      if (done) return;
      deps.setOffer(null);
      poll();
    },
    /** A player event may carry the duration even after polling has stopped. */
    nudge: evaluate,
    markInteracted: stop,
    cancel: stop,
    isDone: () => done,
  };
}
