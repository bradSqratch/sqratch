import type { NextRequest } from "next/server";
import { createAnalyticsEvent } from "@/lib/experience-access";
import { ensureViewerSession } from "@/lib/session";

type ViewerAccess = {
  viewer: { sessionId: string | null; userId: string | null };
  /** The request's session cookie pointed at a UserSession that is gone. */
  staleSessionCookie?: boolean;
};

/**
 * The session id a public Experience request should track under.
 *
 * A live stored session is reused. A stale cookie (its row was deleted) gets a
 * brand-new server-generated id, which inherits no unlocks and no campaign:
 * `campaignId` here is already the freshly resolved value, never the stale
 * row's.
 */
export async function resolveExperienceSessionId(options: {
  access: ViewerAccess;
  request: NextRequest;
  campaignId: string | null;
  ensureSession?: typeof ensureViewerSession;
}) {
  const { access, request, campaignId } = options;
  const ensureSession = options.ensureSession ?? ensureViewerSession;

  return (
    access.viewer.sessionId ||
    (await ensureSession({
      request,
      userId: access.viewer.userId,
      campaignId,
      forceNew: access.staleSessionCookie === true,
    }))
  );
}

/**
 * Analytics must never decide whether a visitor can see the Experience.
 * Returns false (and logs ids for later backfill) when the write fails.
 */
export async function recordExperienceViewSafely(
  event: Parameters<typeof createAnalyticsEvent>[0],
  record: typeof createAnalyticsEvent = createAnalyticsEvent,
) {
  try {
    await record(event);
    return true;
  } catch (error) {
    console.error("[public/experience] view tracking failed", {
      experienceId: event.experienceId ?? null,
      sessionId: event.sessionId ?? null,
      userId: event.userId ?? null,
      error,
    });
    return false;
  }
}
