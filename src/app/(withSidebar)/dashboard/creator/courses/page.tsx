"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { creatorExperienceKey, selectCreatorExperience } from "@/lib/creator-experience-selection";
import { useEffect, useState } from "react";
import { CreatorPageShell } from "@/components/creator/page-shell";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";

type ExperienceListItem = {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  status: "DRAFT" | "PUBLISHED";
  counts: {
    courses: number;
    posts: number;
    questions: number;
  };
};

export default function CreatorCoursesIndexPage() {
  const router = useRouter();
  const { data: session, status: sessionStatus } = useSession();
  const userId = session?.user?.id;
  const [pickerReady, setPickerReady] = useState(false);
  const [loadedUserId, setLoadedUserId] = useState<string | null>(null);
  const [experiences, setExperiences] = useState<ExperienceListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!userId) return;
      setPickerReady(false);
      setLoading(true);
      setError(null);

      try {
        const data = await fetchJson<ExperienceListItem[]>(
          "/api/creator/experiences",
        );
        if (!cancelled) { setExperiences(data); setLoadedUserId(userId); }
      } catch (loadError) {
        if (!cancelled) setError(getErrorMessage(loadError, "Failed to load creator courses."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => { cancelled = true; };
  }, [userId]);

  useEffect(() => {
    if (loading || sessionStatus === "loading" || loadedUserId !== userId) return;
    const showPicker = new URLSearchParams(window.location.search).get("choose") === "1";
    let remembered: string | null = null;
    try { if (userId) remembered = localStorage.getItem(creatorExperienceKey(userId)); } catch {}
    const selected = selectCreatorExperience(experiences.map((item) => item.id), remembered, showPicker);
    if (selected) {
      router.replace(`/dashboard/creator/experiences/${selected}/courses`);
      return;
    }
    setPickerReady(true);
  }, [experiences, loadedUserId, loading, router, sessionStatus, userId]);

  if ((!pickerReady || loadedUserId !== userId) && !error) return <p className="p-6" role="status">Loading experiences…</p>;

  return (
    <CreatorPageShell
      title="Courses"
      description="Courses are attached to a specific experience. Choose an experience below to create courses, edit visibility, and manage lessons."
    >
      {loading ? (
        <PageCard>
          <p className="text-sm text-copy-65">Loading experiences...</p>
        </PageCard>
      ) : error ? (
        <PageCard>
          <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
        </PageCard>
      ) : experiences.length === 0 ? (
        <PageCard>
          <p className="text-sm text-copy-65">
            You need to create an experience first before adding courses.
          </p>
          <Button asChild className="mt-4 rounded-full">
            <Link href="/dashboard/creator/experiences/new">Create an experience</Link>
          </Button>
        </PageCard>
      ) : (
        <div className="grid gap-5 xl:grid-cols-2">
          {experiences.map((experience) => (
            <PageCard key={experience.id}>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-3">
                    <h2 className="text-2xl font-semibold">{experience.title}</h2>
                    <span className="rounded-full border border-edge/10 px-3 py-1 text-xs text-copy-60">
                      {experience.status}
                    </span>
                  </div>
                  <p className="mt-2 text-sm text-copy-55">/{experience.slug}</p>
                </div>
                <div className="rounded-2xl border border-edge/10 bg-inset/20 px-4 py-3 text-center">
                  <p className="text-xs uppercase tracking-[0.24em] text-copy-45">
                    Courses
                  </p>
                  <p className="mt-2 text-2xl font-semibold">
                    {experience.counts.courses}
                  </p>
                </div>
              </div>

              {experience.description && (
                <p className="mt-4 text-sm leading-6 text-copy-70 line-clamp-4">
                  {experience.description}
                </p>
              )}

              <div className="mt-6 flex flex-wrap gap-3">
                <Button
                  asChild
                  className="rounded-full border border-edge bg-primary text-primary-foreground"
                >
                  <Link
                    href={`/dashboard/creator/experiences/${experience.id}/courses`}
                    onClick={() => {
                      try {
                        if (userId) localStorage.setItem(creatorExperienceKey(userId), experience.id);
                      } catch {}
                    }}
                  >
                    Manage courses
                  </Link>
                </Button>
                <Button
                  asChild
                  variant="outline"
                  className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
                >
                  <Link href={`/dashboard/creator/experiences/${experience.id}/edit`}>
                    Edit experience
                  </Link>
                </Button>
              </div>
            </PageCard>
          ))}
        </div>
      )}
    </CreatorPageShell>
  );
}
