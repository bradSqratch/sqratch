"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  getExperienceWorkspaceTabs,
  isExperienceWorkspaceTabActive,
} from "@/lib/experience-workspace";
import { cn } from "@/lib/utils";

export function ExperienceWorkspaceTabs({
  experienceId,
}: {
  experienceId: string;
}) {
  const pathname = usePathname();
  const tabs = getExperienceWorkspaceTabs(experienceId);

  return (
    <nav
      aria-label="Experience sections"
      className="flex gap-1 overflow-x-auto border-b border-edge/10"
    >
      {tabs.map((tab) => {
        const active = isExperienceWorkspaceTabActive(pathname, tab.pathPrefix);
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors",
              active
                ? "border-ink text-ink"
                : "border-transparent text-copy-65 hover:text-ink",
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
