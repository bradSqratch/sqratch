"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ConfirmDestructive } from "@/components/confirm-destructive";
import { discardUnsavedChanges, hasUnsavedChanges, useAnyUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { internalNavigationTarget } from "@/lib/unsaved-navigation";

/**
 * Asks before an in-app link (sidebar, breadcrumbs, any Next `Link`) or the
 * browser Back button leaves a page whose forms hold unsaved edits. Reload, tab
 * close and brand switching are covered elsewhere. Cancelling keeps the page,
 * and every entered value, as it was. Programmatic `router.push` after a save is
 * deliberately not intercepted.
 *
 * Back works through one marked history entry ("sentinel") pushed when a form
 * first becomes dirty on a page: pressing Back lands on the page's own entry, the
 * guard re-pushes the sentinel and asks. Confirming steps back past both entries.
 * Landing on a leftover sentinel while nothing is dirty skips it with one more
 * Back, so no dead step is left behind.
 */
const SENTINEL_KEY = "__sqratchUnsavedGuard";

function isSentinel(state: unknown) {
  return Boolean(state && typeof state === "object" && (state as Record<string, unknown>)[SENTINEL_KEY] === true);
}

function pushSentinel() {
  const state = window.history.state && typeof window.history.state === "object" ? window.history.state : {};
  window.history.pushState({ ...state, [SENTINEL_KEY]: true }, "", window.location.href);
}

export function UnsavedNavigationGuard() {
  const router = useRouter();
  const pathname = usePathname();
  const dirty = useAnyUnsavedChanges();
  const [pending, setPending] = useState<string | null>(null);
  const [pendingBack, setPendingBack] = useState(false);
  const lastFocus = useRef<HTMLElement | null>(null);
  const sentinelActive = useRef(false);
  // Where the previous history step was, to tell Back from Forward onto a leftover sentinel.
  const lastHref = useRef<string | null>(null);

  // A new page needs its own sentinel the next time one of its forms becomes dirty.
  // After a reload the current entry may already be one: adopt it, so one Back skips it.
  useEffect(() => {
    sentinelActive.current = isSentinel(window.history.state);
    lastHref.current = window.location.href;
  }, [pathname]);

  useEffect(() => {
    if (dirty && !sentinelActive.current) {
      pushSentinel();
      sentinelActive.current = true;
    }
  }, [dirty]);

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const from = lastHref.current;
      lastHref.current = window.location.href;
      if (isSentinel(event.state)) {
        // Landed on a leftover sentinel: it is not a real page, step over it in the direction
        // of travel (arriving from the page's own entry means Forward).
        if (!hasUnsavedChanges()) {
          if (from === window.location.href) window.history.forward();
          else window.history.back();
        }
        return;
      }
      if (!sentinelActive.current) return;
      if (hasUnsavedChanges()) {
        // Back from the sentinel landed on the page's own entry: restore the sentinel and ask.
        pushSentinel();
        setPendingBack(true);
      } else {
        // The form was saved or discarded in place; the sentinel is a dead step, keep going back.
        sentinelActive.current = false;
        window.history.back();
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    // Capture phase on the document runs before React/Next handle the click.
    const onClick = (event: MouseEvent) => {
      if (!hasUnsavedChanges()) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      const target = internalNavigationTarget(
        event,
        anchor ? { href: anchor.href, target: anchor.getAttribute("target"), hasDownload: anchor.hasAttribute("download") } : null,
        { origin: window.location.origin, pathname: window.location.pathname, search: window.location.search },
      );
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      lastFocus.current = anchor;
      setPending(target);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  return (
    <ConfirmDestructive
      open={pending !== null || pendingBack}
      onOpenChange={(open) => {
        if (!open) {
          setPending(null);
          setPendingBack(false);
          lastFocus.current?.focus?.();
        }
      }}
      title="Discard unsaved changes?"
      description="You have unsaved edits on this page. Leaving it discards them. Choose Cancel to stay and keep what you entered."
      confirmLabel="Discard and leave"
      onConfirm={() => {
        const target = pending;
        const back = pendingBack;
        setPending(null);
        setPendingBack(false);
        discardUnsavedChanges();
        if (target) router.push(target);
        else if (back) {
          // Past the re-pushed sentinel and the page's own entry.
          sentinelActive.current = false;
          // With no earlier entry (a deep link or new tab) there is nothing to step back to.
          if (window.history.length > 2) window.history.go(-2);
          else router.push("/dashboard");
        }
      }}
    />
  );
}
