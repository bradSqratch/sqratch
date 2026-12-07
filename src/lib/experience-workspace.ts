export type ExperienceWorkspaceTabKey =
  | "edit"
  | "courses"
  | "posts"
  | "questions"
  | "analytics";

export type ExperienceWorkspaceTab = {
  key: ExperienceWorkspaceTabKey;
  label: string;
  href: string;
  // Pathname prefix used to highlight the tab while its screen is open.
  pathPrefix: string;
};

const CREATOR_BASE = "/dashboard/creator";

// Global Q&A and analytics honor `experienceId` as their experience filter
// (qa/page.tsx reads searchParams.get("experienceId"); analytics/page.tsx
// binds useUrlFilters({ experienceId })).
export function getExperienceWorkspaceTabs(
  experienceId: string,
): ExperienceWorkspaceTab[] {
  const id = encodeURIComponent(experienceId);
  const experienceBase = `${CREATOR_BASE}/experiences/${id}`;
  const filter = `experienceId=${id}`;

  return [
    {
      key: "edit",
      label: "Edit",
      href: `${experienceBase}/edit`,
      pathPrefix: `${experienceBase}/edit`,
    },
    {
      key: "courses",
      label: "Courses & lessons",
      href: `${experienceBase}/courses`,
      pathPrefix: `${experienceBase}/courses`,
    },
    {
      key: "posts",
      label: "Posts",
      href: `${experienceBase}/posts`,
      pathPrefix: `${experienceBase}/posts`,
    },
    {
      key: "questions",
      label: "Questions",
      href: `${CREATOR_BASE}/qa?${filter}`,
      pathPrefix: `${CREATOR_BASE}/qa`,
    },
    {
      key: "analytics",
      label: "Analytics",
      href: `${CREATOR_BASE}/analytics?${filter}`,
      pathPrefix: `${CREATOR_BASE}/analytics`,
    },
  ];
}

export function isExperienceWorkspaceTabActive(
  pathname: string | null,
  pathPrefix: string,
) {
  if (!pathname) return false;
  return pathname === pathPrefix || pathname.startsWith(`${pathPrefix}/`);
}

// Public viewer URL. Drafts have no public page (the /x/[slug] loader only
// resolves isActive experiences), so callers must only offer this when published.
export function getPublicExperiencePath(slug: string) {
  return `/x/${encodeURIComponent(slug)}`;
}
