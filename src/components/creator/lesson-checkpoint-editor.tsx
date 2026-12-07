"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ConfirmDestructive } from "@/components/confirm-destructive";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { snapshotOf, useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import {
  CHECKPOINT_MAX_OPTIONS,
  CHECKPOINT_MIN_OPTIONS,
  LEARNER_EXPLANATION,
  PUBLISH_WARNING,
  SWITCH_CONFIRM_TITLE,
  buildPublishBody,
  emptyCheckpointDraft,
  policyStatusLine,
  switchConfirmLines,
  validateCheckpointDraft,
  type CheckpointDraft,
  type ParticipationPolicy,
} from "@/lib/checkpoint-copy";

type CreatorCheckpoint = {
  lessonId: string;
  participationPolicy: ParticipationPolicy;
  current: {
    id: string;
    version: number;
    prompt: string;
    options: string[];
    correctOptionIndex: number;
    publishedAt: string;
  } | null;
  versionCount: number;
};

/**
 * Per-lesson checkpoint authoring. The draft lives only in this component
 * (published versions are immutable), so the dirty-form guard covers it.
 */
export function LessonCheckpointEditor({
  lessonId,
  participationPolicy,
  rewardPoints,
  disabled,
  onChanged,
}: {
  lessonId: string;
  participationPolicy: ParticipationPolicy;
  rewardPoints: number;
  disabled: boolean;
  onChanged: () => Promise<void> | void;
}) {
  const path = `/api/creator/lessons/${encodeURIComponent(lessonId)}/checkpoint`;
  const [info, setInfo] = useState<CreatorCheckpoint | null>(null);
  const [draft, setDraft] = useState<CheckpointDraft>(emptyCheckpointDraft);
  const [showPreview, setShowPreview] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useUnsavedChanges(snapshotOf(draft) !== snapshotOf(emptyCheckpointDraft));

  const load = useCallback(async () => {
    try {
      setInfo(await fetchJson<CreatorCheckpoint>(path));
    } catch (loadError) {
      setError(getErrorMessage(loadError, "Failed to load the checkpoint."));
    }
  }, [path]);

  useEffect(() => {
    void load();
  }, [load]);

  const policy = info?.participationPolicy ?? participationPolicy;
  const current = info?.current ?? null;
  const validationError = validateCheckpointDraft(draft);
  const busy = disabled || publishing || switching;

  function updateOption(index: number, value: string) {
    setDraft((previous) => ({
      ...previous,
      options: previous.options.map((option, i) => (i === index ? value : option)),
    }));
  }

  function addOption() {
    setDraft((previous) =>
      previous.options.length >= CHECKPOINT_MAX_OPTIONS
        ? previous
        : { ...previous, options: [...previous.options, ""] },
    );
  }

  function removeOption(index: number) {
    setDraft((previous) => {
      if (previous.options.length <= CHECKPOINT_MIN_OPTIONS) return previous;
      const correct = previous.correctOptionIndex;
      return {
        ...previous,
        options: previous.options.filter((_, i) => i !== index),
        correctOptionIndex:
          correct === null || correct === index ? null : correct > index ? correct - 1 : correct,
      };
    });
  }

  async function publish() {
    if (validationError || busy) return;
    setPublishing(true);
    setError(null);
    try {
      const result = await fetchJson<{ checkpointId: string; version: number }>(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildPublishBody(draft)),
      });
      setDraft(emptyCheckpointDraft);
      setShowPreview(false);
      await load();
      toast.success(`Checkpoint version ${result.version} published`, {
        description:
          policy === "CHECKPOINT"
            ? "Learners now see the new question."
            : "Learners are not affected until you switch this lesson to checkpoint rewards.",
      });
    } catch (publishError) {
      setError(getErrorMessage(publishError, "Failed to publish the checkpoint."));
    } finally {
      setPublishing(false);
    }
  }

  async function switchPolicy() {
    if (busy) return;
    setSwitching(true);
    setError(null);
    try {
      const result = await fetchJson<{ alreadySwitched: boolean; claimsCreated: number }>(
        `${path}/switch`,
        { method: "POST" },
      );
      await load();
      await onChanged();
      toast.success("Lesson switched to checkpoint rewards", {
        description: result.alreadySwitched
          ? "This lesson was already using checkpoint rewards."
          : result.claimsCreated > 0
            ? rewardPoints > 0
              ? `${result.claimsCreated} learner${result.claimsCreated === 1 ? "" : "s"} sent to the review queue.`
              : `${result.claimsCreated} earlier completion${result.claimsCreated === 1 ? "" : "s"} recorded. Review starts if you add a reward.`
            : "No learners were waiting for review.",
      });
    } catch (switchError) {
      setError(getErrorMessage(switchError, "Failed to switch this lesson."));
    } finally {
      setSwitching(false);
    }
  }

  function startFromCurrent() {
    if (!current) return;
    setDraft({
      prompt: current.prompt,
      options: [...current.options],
      correctOptionIndex: current.correctOptionIndex,
    });
  }

  return (
    <div className="space-y-4 rounded-2xl border border-edge/10 bg-inset/10 p-4">
      <div>
        <h3 className="text-base font-semibold">Checkpoint</h3>
        <p className="mt-1 text-sm text-copy-60" data-testid="checkpoint-policy-status">
          {policyStatusLine({ policy, publishedVersion: current?.version ?? null })}
        </p>
        <p className="mt-1 text-xs text-copy-45">{LEARNER_EXPLANATION}</p>
      </div>

      {current ? (
        <div className="space-y-1 rounded-xl border border-edge/10 bg-inset/20 p-3 text-sm">
          <p className="font-medium">
            Published version {current.version}
            {info && info.versionCount > 1 ? ` (${info.versionCount} versions so far)` : ""}
          </p>
          <p className="text-copy-70">{current.prompt}</p>
          <ul className="list-disc space-y-0.5 pl-5 text-copy-60">
            {current.options.map((option, index) => (
              <li key={index}>
                {option}
                {index === current.correctOptionIndex ? (
                  <span className="ml-2 text-xs text-emerald-700 dark:text-emerald-300">Correct answer</span>
                ) : null}
              </li>
            ))}
          </ul>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={startFromCurrent}
            className="mt-2 rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
          >
            Start a new version from this one
          </Button>
        </div>
      ) : null}

      <div className="space-y-3">
        <p className="text-sm font-medium text-copy-70">
          {current ? "New version" : "Write the checkpoint question"}
        </p>
        <Textarea
          value={draft.prompt}
          disabled={busy}
          maxLength={500}
          onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
          placeholder="Question learners must answer"
          aria-label="Checkpoint question"
          className="min-h-[80px] border-edge/10 bg-inset/20 text-ink placeholder:text-copy-35"
        />
        <fieldset className="space-y-2">
          <legend className="text-xs text-copy-55">
            Answer options (2 to 6). Select the radio button next to the correct answer.
          </legend>
          {draft.options.map((option, index) => (
            <div key={index} className="flex items-center gap-2">
              <input
                type="radio"
                name={`correct-${lessonId}`}
                aria-label={`Mark option ${index + 1} as the correct answer`}
                checked={draft.correctOptionIndex === index}
                disabled={busy}
                onChange={() => setDraft({ ...draft, correctOptionIndex: index })}
              />
              <Input
                value={option}
                disabled={busy}
                maxLength={200}
                aria-label={`Option ${index + 1}`}
                onChange={(event) => updateOption(index, event.target.value)}
                placeholder={`Option ${index + 1}`}
                className="border-edge/10 bg-inset/20 text-ink placeholder:text-copy-35"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || draft.options.length <= CHECKPOINT_MIN_OPTIONS}
                onClick={() => removeOption(index)}
                aria-label={`Remove option ${index + 1}`}
                className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
              >
                Remove
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || draft.options.length >= CHECKPOINT_MAX_OPTIONS}
            onClick={addOption}
            className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
          >
            Add option
          </Button>
        </fieldset>

        {validationError && snapshotOf(draft) !== snapshotOf(emptyCheckpointDraft) ? (
          <p className="text-xs text-copy-55">{validationError}</p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={busy || Boolean(validationError)}
            onClick={() => setShowPreview((value) => !value)}
            className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
          >
            {showPreview ? "Hide preview" : "Preview as learner"}
          </Button>
          <ConfirmDestructive
            title="Publish this checkpoint?"
            description={PUBLISH_WARNING}
            confirmLabel="Publish checkpoint"
            destructive={false}
            onConfirm={publish}
            trigger={
              <Button
                type="button"
                disabled={busy || Boolean(validationError)}
                className="rounded-full border border-edge bg-primary px-4 text-primary-foreground"
              >
                {publishing ? "Publishing..." : "Publish checkpoint"}
              </Button>
            }
          />
        </div>
        <p className="text-xs text-copy-45">{PUBLISH_WARNING}</p>

        {showPreview && !validationError ? (
          <div className="space-y-3 rounded-xl border border-dashed border-edge/20 p-4" aria-label="Learner preview">
            <p className="text-xs uppercase tracking-[0.2em] text-copy-45">Learner preview</p>
            <p className="text-base font-medium leading-7">{draft.prompt.trim()}</p>
            <div className="space-y-2">
              {draft.options.map((option, index) => (
                <label
                  key={index}
                  className="flex items-start gap-3 rounded-2xl border border-edge/10 bg-inset/20 p-3 text-sm"
                >
                  <input type="radio" name={`preview-${lessonId}`} disabled className="mt-1" />
                  <span>{option.trim()}</span>
                </label>
              ))}
            </div>
            <Button type="button" disabled className="rounded-full">
              Submit answer
            </Button>
          </div>
        ) : null}
      </div>

      {policy === "LEGACY_SELF_REPORTED" && current ? (
        <div className="border-t border-edge/10 pt-4">
          <ConfirmDestructive
            title={SWITCH_CONFIRM_TITLE}
            description={
              <span className="block space-y-2">
                {switchConfirmLines(rewardPoints).map((line) => (
                  <span key={line} className="block">{line}</span>
                ))}
              </span>
            }
            confirmLabel="Switch to checkpoint rewards"
            onConfirm={switchPolicy}
            trigger={
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                className="rounded-full border-red-400/45 bg-red-500/10 px-4 text-red-700 dark:text-red-200 hover:bg-red-500/20"
              >
                {switching ? "Switching..." : "Switch this lesson to checkpoint rewards"}
              </Button>
            }
          />
          <p className="mt-2 text-xs text-copy-45">One-way. Publish and check your checkpoint first.</p>
        </div>
      ) : null}

      {error ? <p className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
    </div>
  );
}
