import Link from "next/link";
import { ChangeExperienceLink } from "@/components/creator/change-experience-link";
import { notFound } from "next/navigation";
import { ExperienceWorkspaceTabs } from "@/components/creator/experience-workspace-tabs";
import {
  getCreatorContext,
  getOwnedExperienceForCreator,
} from "@/lib/creator-auth";
import { getPublicExperiencePath } from "@/lib/experience-workspace";

export default async function CreatorExperienceWorkspaceLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const creator = await getCreatorContext();

  if (!creator) {
    notFound();
  }

  // Ownership is checked server-side against the session; other creators'
  // (or unknown) experience ids resolve to 404.
  const experience = await getOwnedExperienceForCreator(id, creator.userId);

  if (!experience) {
    notFound();
  }

  const isPublished = experience.isActive;

  return (
    <div>
      <header className="px-6 pt-6 sm:px-8">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="min-w-0 truncate text-xl font-semibold tracking-tight text-ink">
            {experience.title}
          </h2>
          <span
            className={
              isPublished
                ? "rounded-full border border-edge/10 bg-glass-5 px-2.5 py-0.5 text-xs font-semibold text-ink"
                : "rounded-full border border-edge/10 px-2.5 py-0.5 text-xs font-semibold text-copy-65"
            }
          >
            {isPublished ? "Published" : "Draft"}
          </span>
          <ChangeExperienceLink />
          <Link
            href="/dashboard/creator/experiences"
            className="ml-auto text-sm text-copy-65 underline underline-offset-4 hover:text-ink focus-visible:text-ink focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 rounded-sm"
          >
            All experiences
          </Link>
        </div>
        <div className="mt-1 text-sm text-copy-65">
          {isPublished ? (
            <Link
              href={getPublicExperiencePath(experience.slug)}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4 hover:text-ink"
            >
              Open public page
            </Link>
          ) : (
            <span>The public page is available after you publish.</span>
          )}
        </div>
        <ExperienceWorkspaceTabs experienceId={experience.id} />
      </header>
      {children}
    </div>
  );
}
