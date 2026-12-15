"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { CreatorPageShell } from "@/components/creator/page-shell";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { ConfirmDestructive } from "@/components/confirm-destructive";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { snapshotOf, useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import {
  courseDraftFromSaved,
  isCourseDraftDirty,
  summarizeCourse,
  type CourseDraft,
} from "@/lib/course-draft";
import { summarizeCourseContent } from "@/lib/creator-lesson-summary";

type Course = {
  id: string;
  title: string;
  description: string | null;
  access: "PUBLIC" | "PRIVATE";
  sortOrder: number;
  completionPointsReward: number;
  lessons: Array<{
    id: string;
    title: string;
    description: string | null;
    videoSource: "YOUTUBE" | "UPLOAD";
    participationPolicy?: "LEGACY_SELF_REPORTED" | "CHECKPOINT";
    productCount: number;
  }>;
};

type CoursesResponse = {
  experience: {
    id: string;
    title: string;
    slug: string;
  };
  courses: Course[];
};

const emptyCourse = {
  title: "",
  description: "",
  access: "PUBLIC" as "PUBLIC" | "PRIVATE",
  sortOrder: 0,
  completionPointsReward: 0,
};

export default function CreatorExperienceCoursesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: experienceId } = use(params);
  const [data, setData] = useState<CoursesResponse | null>(null);
  const [newCourse, setNewCourse] = useState(emptyCourse);
  const [savingNew, setSavingNew] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useUnsavedChanges(snapshotOf(newCourse) !== snapshotOf(emptyCourse));

  const load = useCallback(async () => {
    setError(null);

    try {
      const result = await fetchJson<CoursesResponse>(
        `/api/creator/courses?experienceId=${experienceId}`,
      );
      setData(result);
    } catch (loadError) {
      setError(getErrorMessage(loadError, "Failed to load courses."));
    }
  }, [experienceId]);

  useEffect(() => {
    if (!experienceId) {
      return;
    }

    void load();
  }, [experienceId, load]);

  async function createCourse() {
    if (!newCourse.title.trim() || savingNew || savingId || deletingId) {
      return;
    }

    setSavingNew(true);
    setError(null);

    try {
      await fetchJson("/api/creator/courses", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          experienceId,
          ...newCourse,
        }),
      });
      setNewCourse(emptyCourse);
      await load();
    } catch (saveError) {
      setError(getErrorMessage(saveError, "Failed to create course."));
    } finally {
      setSavingNew(false);
    }
  }

  async function saveCourse(course: CourseDraft) {
    if (savingNew || savingId || deletingId) {
      return;
    }

    setSavingId(course.id);
    setError(null);

    try {
      await fetchJson("/api/creator/courses", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(course),
      });
      await load();
    } catch (saveError) {
      setError(getErrorMessage(saveError, "Failed to update course."));
    } finally {
      setSavingId(null);
    }
  }

  async function deleteCourse(courseId: string) {
    if (savingNew || savingId || deletingId) {
      return;
    }

    setDeletingId(courseId);
    setError(null);

    try {
      await fetchJson("/api/creator/courses", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: courseId }),
      });
      await load();
      toast.success("Course deleted", {
        description: "The course and its lessons were removed.",
      });
    } catch (deleteError) {
      setError(getErrorMessage(deleteError, "Failed to delete course."));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <CreatorPageShell
      title={data ? `${data.experience.title} Courses` : "Manage Courses"}
      description="Create and update the courses under this experience, control whether they are public or private, and jump into lesson management."
      actions={
        <div className="flex flex-wrap gap-3">
          <Button
            asChild
            variant="outline"
            className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
          >
            <Link href="/dashboard/creator/experiences">Back to experiences</Link>
          </Button>
          {data ? (
            <Button
              asChild
              variant="outline"
              className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
            >
              <Link href={`/dashboard/creator/experiences/${experienceId}/edit`}>
                Edit experience
              </Link>
            </Button>
          ) : null}
        </div>
      }
    >
      {error && (
        <PageCard>
          <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
        </PageCard>
      )}

      {!data ? (
        <PageCard>
          <p className="text-sm text-copy-65">Loading courses...</p>
        </PageCard>
      ) : data.courses.length === 0 ? (
        <PageCard>
          <p className="text-sm text-copy-65">
            No courses yet. Create a course below, then open Manage lessons on that course to add lessons.
          </p>
        </PageCard>
      ) : (
        <div className="space-y-5">
          {data.courses.map((course) => (
            <EditableCourseCard
              key={course.id}
              course={course}
              saving={savingId === course.id}
              deleting={deletingId === course.id}
              disabled={savingNew || savingId !== null || deletingId !== null}
              onSave={saveCourse}
              onDelete={deleteCourse}
            />
          ))}
        </div>
      )}

      <PageCard>
        <h2 className="text-xl font-semibold">Create course</h2>
        <p className="mt-2 text-sm text-copy-60">
          Create the course first, then use <span className="font-medium text-ink">Manage lessons</span> on that course card to add lessons.
        </p>
        <div className="mt-5 grid gap-4 lg:grid-cols-2">
          <div className="space-y-2">
            <p className="text-sm text-copy-70">Course title</p>
            <Input
              value={newCourse.title}
              onChange={(event) =>
                setNewCourse((current) => ({
                  ...current,
                  title: event.target.value,
                }))
              }
              placeholder="Course title"
              className="border-edge/10 bg-inset/20 text-ink placeholder:text-copy-35"
            />
          </div>
          <div className="space-y-2">
            <p className="text-sm text-copy-70">Display order</p>
            <Input
              type="number"
              value={newCourse.sortOrder}
              onChange={(event) =>
                setNewCourse((current) => ({
                  ...current,
                  sortOrder: Number(event.target.value || 0),
                }))
              }
              placeholder="Display order"
              className="border-edge/10 bg-inset/20 text-ink placeholder:text-copy-35"
            />
            <p className="text-xs text-copy-45">Lower numbers appear first.</p>
          </div>
          <div className="space-y-2">
            <p className="text-sm text-copy-70">Course completion points</p>
            <Input
              type="number"
              min={0}
              max={1000}
              value={newCourse.completionPointsReward}
              onChange={(event) =>
                setNewCourse((current) => ({
                  ...current,
                  completionPointsReward: Number(event.target.value || 0),
                }))
              }
              placeholder="0"
              className="border-edge/10 bg-inset/20 text-ink placeholder:text-copy-35"
            />
            <p className="text-xs text-copy-45">
              Awarded once when a user completes all active lessons in this
              course. Use 0 for no reward.
            </p>
          </div>
        </div>
        <Textarea
          value={newCourse.description}
          onChange={(event) =>
            setNewCourse((current) => ({
              ...current,
              description: event.target.value,
            }))
          }
          placeholder="Course description"
          className="mt-4 min-h-[140px] border-edge/10 bg-inset/20 text-ink placeholder:text-copy-35"
        />
        <div className="mt-4 flex flex-wrap gap-4">
          <select
            value={newCourse.access}
            onChange={(event) =>
              setNewCourse((current) => ({
                ...current,
                access: event.target.value as "PUBLIC" | "PRIVATE",
              }))
            }
            className="flex h-10 rounded-md border border-edge/10 bg-inset/20 px-3 text-sm text-ink"
          >
            <option value="PUBLIC">Public</option>
            <option value="PRIVATE">Private</option>
          </select>
          <Button
            type="button"
            onClick={() => void createCourse()}
            disabled={
              savingNew ||
              savingId !== null ||
              deletingId !== null ||
              !newCourse.title.trim()
            }
            className="rounded-full border border-edge bg-primary text-primary-foreground"
          >
            {savingNew ? "Creating..." : "Create course"}
          </Button>
        </div>
      </PageCard>
    </CreatorPageShell>
  );
}

function EditableCourseCard({
  course,
  saving,
  deleting,
  disabled,
  onSave,
  onDelete,
}: {
  course: Course;
  saving: boolean;
  deleting: boolean;
  disabled: boolean;
  onSave: (course: CourseDraft) => Promise<void>;
  onDelete: (courseId: string) => Promise<void>;
}) {
  // Keyed on the saved values (not the course object): reloading the list after
  // another card saves or deletes recreates every object but must not wipe this
  // card's unsaved edits.
  const savedDraft = useMemo<CourseDraft>(
    () =>
      courseDraftFromSaved({
        id: course.id,
        title: course.title,
        description: course.description,
        access: course.access,
        sortOrder: course.sortOrder,
        completionPointsReward: course.completionPointsReward,
      }),
    [
      course.id,
      course.title,
      course.description,
      course.access,
      course.sortOrder,
      course.completionPointsReward,
    ],
  );
  const [draft, setDraft] = useState<CourseDraft>(savedDraft);

  useEffect(() => {
    setDraft(savedDraft);
  }, [savedDraft]);

  useUnsavedChanges(isCourseDraftDirty(draft, savedDraft));

  const summary = summarizeCourse(course);
  const content = summarizeCourseContent(course.lessons);

  const lessonManagementHref = `/dashboard/creator/courses/${course.id}/lessons`;

  return (
    <PageCard>
      <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-copy-70">
        <span className="min-w-0 break-words text-sm font-medium text-ink">{course.title}</span>
        <span className="rounded-full border border-edge/15 px-2.5 py-0.5">{summary.accessLabel}</span>
        <span className="rounded-full border border-edge/15 px-2.5 py-0.5 tabular-nums">{summary.pointsLabel}</span>
        <span className="rounded-full border border-edge/15 px-2.5 py-0.5 tabular-nums">{summary.lessonCountLabel}</span>
        <span className="rounded-full border border-edge/15 px-2.5 py-0.5 tabular-nums">{content.productsLabel}</span>
        <span
          className={
            content.checkpointCount > 0
              ? "rounded-full border border-emerald-500/30 px-2.5 py-0.5 tabular-nums text-emerald-700 dark:text-emerald-300"
              : "rounded-full border border-edge/15 px-2.5 py-0.5 tabular-nums"
          }
        >
          {content.checkpointsLabel}
        </span>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-2">
          <p className="text-sm text-copy-70">Course title</p>
          <Input
            value={draft.title}
            onChange={(event) =>
              setDraft((current) => ({ ...current, title: event.target.value }))
            }
            className="border-edge/10 bg-inset/20 text-ink"
          />
        </div>
        <div className="space-y-2">
          <p className="text-sm text-copy-70">Display order</p>
          <Input
            type="number"
            value={draft.sortOrder}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                sortOrder: Number(event.target.value || 0),
              }))
            }
            className="border-edge/10 bg-inset/20 text-ink"
          />
          <p className="text-xs text-copy-45">Lower numbers appear first.</p>
        </div>
        <div className="space-y-2">
          <p className="text-sm text-copy-70">Course completion points</p>
          <Input
            type="number"
            min={0}
            max={1000}
            value={draft.completionPointsReward}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                completionPointsReward: Number(event.target.value || 0),
              }))
            }
            className="border-edge/10 bg-inset/20 text-ink"
          />
          <p className="text-xs text-copy-45">
            Awarded once when a user completes all active lessons. Use 0 for no
            reward.
          </p>
        </div>
      </div>
      <Textarea
        value={draft.description || ""}
        onChange={(event) =>
          setDraft((current) => ({
            ...current,
            description: event.target.value,
          }))
        }
        className="mt-4 min-h-[120px] border-edge/10 bg-inset/20 text-ink"
      />
      <div className="mt-4 flex flex-wrap items-center gap-4">
        <select
          value={draft.access}
          onChange={(event) =>
            setDraft((current) => ({
              ...current,
              access: event.target.value as "PUBLIC" | "PRIVATE",
            }))
          }
          className="flex h-10 rounded-md border border-edge/10 bg-inset/20 px-3 text-sm text-ink"
        >
          <option value="PUBLIC">Public</option>
          <option value="PRIVATE">Private</option>
        </select>
        <Button
          type="button"
          onClick={() => void onSave(draft)}
          disabled={disabled || !draft.title.trim()}
          className="rounded-full border border-edge bg-primary text-primary-foreground"
        >
          {saving ? "Saving..." : "Save course"}
        </Button>
        <Button
          asChild={!disabled}
          disabled={disabled}
          variant="outline"
          className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
        >
          {disabled ? (
            <span>Manage lessons</span>
          ) : (
            <Link href={lessonManagementHref}>Manage lessons</Link>
          )}
        </Button>
        <div className="mt-2 w-full border-t border-red-300/20 pt-4 sm:mt-0 sm:w-auto sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0">
          <ConfirmDestructive
            title={`Delete course "${course.title}"?`}
            description="This also deletes every lesson in this course and their uploaded videos. This cannot be undone."
            confirmLabel="Delete course"
            onConfirm={() => onDelete(course.id)}
            trigger={
              <Button
                type="button"
                variant="outline"
                disabled={disabled}
                className="rounded-full border-red-400/45 bg-red-500/10 text-red-700 dark:text-red-200 hover:border-red-300/70 hover:bg-red-500/20 hover:text-red-100"
              >
                {deleting ? "Deleting..." : "Delete course"}
              </Button>
            }
          />
        </div>
      </div>
    </PageCard>
  );
}
