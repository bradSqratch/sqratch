"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { creatorExperienceKey, selectCreatorExperience } from "@/lib/creator-experience-selection";
import { useCallback, useEffect, useRef, useState } from "react";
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

export default function CreatorPostsIndexPage() {
  const router = useRouter();
  const { data: session, status: sessionStatus } = useSession();
  const userId = session?.user?.id;
  const loadVersion = useRef(0);
  const [pickerReady, setPickerReady] = useState(false);
  const [loadedUserId, setLoadedUserId] = useState<string | null>(null);
  const [experiences, setExperiences] = useState<ExperienceListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!userId) return;
    const version = ++loadVersion.current;
    setPickerReady(false);
    setLoading(true);
    setError(null);

    try {
      const data = await fetchJson<ExperienceListItem[]>(
        "/api/creator/experiences",
      );
      if (version !== loadVersion.current) return;
      setExperiences(data);
      setLoadedUserId(userId);
    } catch (loadError) {
      if (version === loadVersion.current) setError(getErrorMessage(loadError, "Failed to load creator posts."));
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void load();
    return () => { loadVersion.current += 1; };
  }, [load]);

  useEffect(() => {
    if (loading || sessionStatus === "loading" || loadedUserId !== userId) return;
    const showPicker = new URLSearchParams(window.location.search).get("choose") === "1";
    let remembered: string | null = null;
    try { if (userId) remembered = localStorage.getItem(creatorExperienceKey(userId)); } catch {}
    const selected = selectCreatorExperience(experiences.map((item) => item.id), remembered, showPicker);
    if (selected) {
      router.replace(`/dashboard/creator/experiences/${selected}/posts`);
      return;
    }
    setPickerReady(true);
  }, [experiences, loadedUserId, loading, router, sessionStatus, userId]);

  if ((!pickerReady || loadedUserId !== userId) && !error) return <p className="p-6" role="status">Loading experiences…</p>;

  return (
    <CreatorPageShell
      title="Posts"
      description="Posts are attached to a specific experience. Choose an experience below to open its post feed and publish updates as the creator owner."
    >
      {loading ? (
        <PageCard>
          <p className="text-sm text-copy-65">Loading experiences...</p>
        </PageCard>
      ) : error ? (
        <PageCard>
          <div role="alert" className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 break-words text-sm text-red-700 dark:text-red-300">
              {error}
            </p>
            <Button type="button" variant="outline" onClick={() => void load()}>
              Retry
            </Button>
          </div>
        </PageCard>
      ) : experiences.length === 0 ? (
        <PageCard>
          <p className="text-sm text-copy-65">
            You need to create an experience first before publishing posts.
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
                    Posts
                  </p>
                  <p className="mt-2 text-2xl font-semibold">
                    {experience.counts.posts}
                  </p>
                </div>
              </div>

              {experience.description && (
                <p className="mt-4 text-sm leading-6 text-copy-70">
                  {experience.description}
                </p>
              )}

              <div className="mt-6 flex flex-wrap gap-3">
                <Button
                  asChild
                  className="rounded-full border border-edge bg-primary text-primary-foreground"
                >
                  <Link href={`/dashboard/creator/experiences/${experience.id}/posts`}
                    onClick={() => {
                      try {
                        if (userId) localStorage.setItem(creatorExperienceKey(userId), experience.id);
                      } catch {}
                    }}>
                    Manage posts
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
