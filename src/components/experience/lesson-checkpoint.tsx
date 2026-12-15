"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";
import { useLatestRequest } from "@/hooks/use-latest-request";
import {
  checkpointFeedback,
  claimStatusMessage,
  lessonRewardLine,
  type CheckpointFeedback,
  type CheckpointResultCode,
  type ClaimStatus,
} from "@/lib/checkpoint-copy";

type PublicCheckpoint = {
  id: string;
  version: number;
  prompt: string;
  options: string[];
};

type CheckpointState = {
  checkpoint: PublicCheckpoint | null;
  qualified: boolean;
  claimStatus: ClaimStatus | null;
  requiresSignIn: boolean;
  /** The viewer this state belongs to; compared with the tag the page was opened for. */
  viewerTag?: string | null;
};

type SubmitResult = {
  result: CheckpointResultCode;
  retryAt?: string;
  pointsAwarded?: number;
};

const feedbackClass: Record<CheckpointFeedback["tone"], string> = {
  success: "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  info: "border-edge/20 bg-inset/20 text-copy-70",
  warning: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200",
  error: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
};

/**
 * Learner-facing checkpoint question. It only ever receives the prompt and the
 * option text: grading happens on the server and no answer is present here.
 */
export function LessonCheckpoint({
  experienceSlug,
  lessonId,
  points,
  isLoggedIn,
  isOwner,
  claimStatus: initialClaimStatus,
  returnTo,
  viewerTag,
  onQualified,
}: {
  experienceSlug: string;
  lessonId: string;
  points: number;
  isLoggedIn: boolean;
  isOwner: boolean;
  claimStatus: ClaimStatus | null;
  returnTo: string;
  /** Issued with the lesson page; answers are only accepted for this viewer. */
  viewerTag: string | null;
  onQualified: () => void;
}) {
  const [state, setState] = useState<CheckpointState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<CheckpointFeedback | null>(null);
  const submittingRef = useRef(false);
  const beginLoad = useLatestRequest();
  const path = `/api/public/experience/${encodeURIComponent(experienceSlug)}/lessons/${encodeURIComponent(lessonId)}/checkpoint`;

  const load = useCallback(async (keepFeedback = false) => {
    const request = beginLoad();
    setLoadError(null);
    try {
      const result = await fetchJson<CheckpointState>(path, { signal: request.signal });
      if (!request.isCurrent()) return;
      if (!viewerTag || result.viewerTag !== viewerTag) {
        // The account changed after this page opened: its qualification is not this page's viewer's.
        setState(null);
        setLoadError("Your account changed in another tab. Reload this page to continue.");
        return;
      }
      setState(result);
      if (result.qualified) onQualified();
      setSelected(null);
      if (!keepFeedback) setFeedback(null);
    } catch (error) {
      if (request.isCurrent()) setLoadError(getErrorMessage(error, "Failed to load the checkpoint."));
    }
  }, [beginLoad, onQualified, path, viewerTag]);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit() {
    const checkpoint = state?.checkpoint;
    if (!checkpoint || selected === null || submittingRef.current) return;

    submittingRef.current = true;
    setSubmitting(true);
    setFeedback(null);

    try {
      const response = await fetch(path, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ checkpointId: checkpoint.id, selectedIndex: selected, viewerTag }),
      });
      const body = (await response.json().catch(() => null)) as
        | { data?: SubmitResult; error?: string; code?: string }
        | null;

      if (response.status === 409 && body?.code?.startsWith("VIEWER_")) {
        // The account changed after this page opened. Nothing was recorded for either account.
        setFeedback({
          tone: "warning",
          text: "Your account changed in another tab, so this answer wasn't submitted. Switch back to the original account and try again, or reload to continue with the current account.",
        });
        return;
      }

      if (response.status === 401) {
        setState((current) => (current ? { ...current, requiresSignIn: true } : current));
        setFeedback({ tone: "info", text: "Sign in to submit your answer." });
        return;
      }

      // A 429 still carries `data.result: RATE_LIMITED` with the retry time.
      if (!body?.data?.result) {
        setFeedback({
          tone: "error",
          text: body?.error || "Could not submit your answer. Please try again.",
        });
        return;
      }

      const next = checkpointFeedback({ ...body.data, isOwner });
      setFeedback(next);

      if (next.reload || body.data.result === "CORRECT" || body.data.result === "ALREADY_QUALIFIED") {
        await load(true);
      }
    } catch {
      setFeedback({ tone: "error", text: "Could not submit your answer. Check your connection and try again." });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  const claimStatus = state?.claimStatus ?? initialClaimStatus;
  const claimMessage = isOwner ? null : claimStatusMessage(claimStatus, points);
  const rewardLine = lessonRewardLine({ policy: "CHECKPOINT", points, isOwner });
  const checkpoint = state?.checkpoint ?? null;
  const needsSignIn = !isLoggedIn || state?.requiresSignIn === true;
  const qualified = state?.qualified === true;
  const loginHref = `/login?next=${encodeURIComponent(returnTo)}`;
  const questionId = `checkpoint-question-${lessonId}`;

  return (
    <PageCard>
      <h2 className="text-xl font-semibold">Checkpoint</h2>
      {state && !qualified && !isOwner && checkpoint ? (
        <p className="mt-2 text-sm text-copy-70">Answer correctly to complete this lesson.</p>
      ) : null}
      {rewardLine ? (
        <p className="mt-2 text-sm text-copy-65">
          {rewardLine}. Points are granted only after a correct answer.
        </p>
      ) : null}
      {isOwner ? (
        <p className="mt-2 text-sm text-copy-55">
          You are viewing your own lesson. You can try the question, but owners do not earn points.
        </p>
      ) : null}
      {claimMessage ? (
        <p className="mt-3 rounded-2xl border border-edge/20 bg-inset/20 p-3 text-sm text-copy-70" role="status">
          {claimMessage}
        </p>
      ) : null}

      {loadError ? (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-red-700 dark:text-red-300">{loadError}</p>
          <Button type="button" variant="outline" onClick={() => void load()} className="rounded-full">
            Try again
          </Button>
        </div>
      ) : !state ? (
        <p className="mt-4 text-sm text-copy-65">Loading checkpoint...</p>
      ) : !checkpoint ? (
        <p className="mt-4 text-sm text-copy-65">
          No checkpoint question is available for this lesson right now.
        </p>
      ) : (
        <fieldset className="mt-5 space-y-4" aria-labelledby={questionId} disabled={submitting}>
          <legend id={questionId} className="text-base font-medium leading-7">
            {checkpoint.prompt}
          </legend>
          <div className="space-y-2">
            {checkpoint.options.map((option, index) => (
              <label
                key={index}
                className="flex cursor-pointer items-start gap-3 rounded-2xl border border-edge/10 bg-inset/20 p-3 text-sm has-[:checked]:border-edge/50"
              >
                <input
                  type="radio"
                  name={`checkpoint-${checkpoint.id}`}
                  className="mt-1"
                  checked={selected === index}
                  onChange={() => setSelected(index)}
                />
                <span>{option}</span>
              </label>
            ))}
          </div>

          {qualified ? (
            <p className="text-sm text-copy-65">You have already answered this checkpoint correctly.</p>
          ) : needsSignIn ? (
            <div className="space-y-2">
              <p className="text-sm text-copy-65">Sign in to submit your answer and earn the reward.</p>
              <Button asChild className="rounded-full border border-edge bg-primary text-primary-foreground">
                <Link href={loginHref}>Sign in to answer</Link>
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              onClick={() => void submit()}
              disabled={selected === null || submitting}
              className="rounded-full border border-edge bg-primary text-primary-foreground"
            >
              {submitting ? "Checking..." : "Submit answer"}
            </Button>
          )}
        </fieldset>
      )}

      {feedback ? (
        <p
          role="status"
          className={`mt-4 rounded-2xl border p-3 text-sm ${feedbackClass[feedback.tone]}`}
        >
          {feedback.text}
        </p>
      ) : null}
    </PageCard>
  );
}
