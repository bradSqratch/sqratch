"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { SqratchLogo } from "@/components/brand/sqratch-logo";
import { PublicThemeToggle } from "@/components/theme-select";

export type CommonNavbarProps = {
  logoHref?: string;
  variant?: "dark" | "light";
};

export default function CommonNavbar({
  logoHref = "/",
  variant = "dark",
}: CommonNavbarProps) {
  const isLight = variant === "light";
  const { data: session, status } = useSession();
  const pathname = usePathname();
  // The link would point at the page the viewer is already on (or bounce straight back).
  const hideAuthLink = pathname === "/login" || pathname === "/approval-pending";
  // One auth-aware link. Nothing is rendered while the session is resolving,
  // so a signed-in viewer never sees a misleading "Sign in" flash.
  const authLink =
    status === "loading" || hideAuthLink
      ? null
      : session
        ? { href: "/dashboard", label: "Dashboard" }
        : { href: "/login", label: "Sign in" };

  return (
    <header
      className={
        isLight
          ? "fixed inset-x-0 top-0 z-50 border-b border-black/5 bg-card/85 backdrop-blur-md"
          : `
        fixed top-0 left-0 right-0 z-50
        bg-card/85 dark:bg-black/80
        backdrop-blur-sm
        shadow-[inset_0_-1px_0_rgba(0,50,53,0.2)]
      `
      }
    >
      <div className="mx-auto flex max-w-6xl items-center justify-between px-3 py-2 sm:px-6 lg:px-8">
        <Link href={logoHref} className="flex items-center">
          <SqratchLogo
            priority
            className="h-[22px] w-auto drop-shadow-[0_0_22px_rgba(255,255,255,0.4)] sm:h-[24px] md:h-[26px]"
          />
        </Link>

        <div className="flex items-center gap-2 sm:gap-3">
          {authLink && (
            <Link
              href={authLink.href}
              className={`inline-flex items-center justify-center rounded-full
                  border bg-transparent
                  h-8 px-3 text-[12px] sm:h-9 sm:px-4 sm:text-[13px] md:h-10 md:px-5 md:text-[14px]
                  leading-none font-normal transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
                    isLight
                      ? "border-black/20 text-black hover:bg-black hover:text-white"
                      : "border-edge text-ink hover:bg-primary hover:text-primary-foreground"
                  }`}
            >
              {authLink.label}
            </Link>
          )}
          <PublicThemeToggle />
        </div>

        {/* Actions */}
        {/* <div className="flex items-center gap-4">
              <Link
                href="https://calendly.com/sqratch"
                className="
                  inline-flex items-center justify-center rounded-full
                  border border-edge bg-transparent
                  h-8 px-3 text-[12px] sm:h-9 sm:px-4 sm:text-[13px] md:h-10 md:px-5 md:text-[14px]
                  leading-none font-normal text-ink
                  hover:bg-primary hover:text-primary-foreground transition-colors
                  whitespace-nowrap
                "
              >
                Become a Partner
              </Link>
            </div> */}
      </div>
    </header>
  );
}
