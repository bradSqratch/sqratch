"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function ChangeExperienceLink() {
  const pathname = usePathname();
  const section = pathname.includes("/posts") ? "posts" : "courses";
  return (
    <Link
      href={`/dashboard/creator/${section}?choose=1`}
      className="text-sm text-copy-65 underline underline-offset-4 hover:text-ink focus-visible:ring-[3px] focus-visible:ring-ring/50 rounded-sm"
    >
      Change experience
    </Link>
  );
}
