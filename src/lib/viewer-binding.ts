/**
 * Viewer binding for lesson mutations.
 *
 * A request's cookies say who is asking *now*; they cannot say who the page that queued the
 * request was showing. A save that waits out a slow response, a retry or a hidden tab can be
 * delivered after the browser switched accounts in another tab, and would then be credited to the
 * wrong person. The page therefore carries an opaque viewer tag from the moment it loaded, and the
 * server refuses any mutation whose tag does not match the viewer its cookies resolve to.
 *
 * The tag is an HMAC of the viewer's identity under a server-only key: stateless, stable for the
 * life of that identity (so clients can compare tags directly), and revealing neither the user id
 * nor the session id. It is never an authorisation: the server still authenticates the real viewer
 * from the request and only uses the tag to detect that the viewer changed.
 *
 *  - signed-in viewer  -> tag of "u:<userId>"
 *  - guest with an unclaimed live session -> tag of "s:<sessionId>:-". A session claimed by a
 *    member can no longer issue a guest tag; subsequent guests establish a fresh session.
 *  - anything else (no session, stale cookie) -> no tag; every tag mismatches it.
 *
 * A guest tag is deliberately not honoured for a signed-in viewer. Progress a guest already saved
 * moves to the account through the existing sign-in transfer; an unsaved guest save is refused
 * instead of being replayed under whoever signed in.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type ViewerIdentity = {
  userId?: string | null;
  sessionId?: string | null;
  /** `UserSession.userId` of the guest's session; part of a guest's identity. */
  sessionLinkedUserId?: string | null;
};

export type ViewerTagRejection = "VIEWER_TAG_REQUIRED" | "VIEWER_TAG_INVALID" | "VIEWER_CHANGED";

export type ViewerTagCheck = { ok: true; tag: string } | { ok: false; code: ViewerTagRejection };

export class ViewerBindingUnavailableError extends Error {
  constructor() {
    super("Viewer binding is unavailable: the server secret is not configured.");
    this.name = "ViewerBindingUnavailableError";
  }
}

const TAG_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function bindingKey(purpose: string): Buffer {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new ViewerBindingUnavailableError();
  return createHmac("sha256", secret).update(purpose).digest();
}

function identityFor(viewer: ViewerIdentity) {
  return viewer.userId
    ? `u:${viewer.userId}`
    : viewer.sessionId && !viewer.sessionLinkedUserId
      ? `s:${viewer.sessionId}:-`
      : null;
}

/** The tag for a viewer, or null when the viewer has no durable identity yet. */
export function viewerTagFor(viewer: ViewerIdentity): string | null {
  const identity = identityFor(viewer);
  return identity
    ? createHmac("sha256", bindingKey("sqratch:viewer-tag:v1")).update(identity).digest("base64url")
    : null;
}

/** Browser-storage scope only. The mutation routes never accept this value. */
export function lessonResumeNamespace(viewer: ViewerIdentity, lessonId: string): string | null {
  const identity = identityFor(viewer);
  return identity
    ? createHmac("sha256", bindingKey("sqratch:device-resume:v1"))
        .update(JSON.stringify([identity, lessonId])).digest("base64url")
    : null;
}

/** Compares the tag a page sent with the viewer the request's cookies resolve to. */
export function checkViewerTag(expected: unknown, current: ViewerIdentity): ViewerTagCheck {
  if (typeof expected !== "string" || expected.length === 0) return { ok: false, code: "VIEWER_TAG_REQUIRED" };
  if (!TAG_PATTERN.test(expected)) return { ok: false, code: "VIEWER_TAG_INVALID" };
  const actual = viewerTagFor(current);
  if (!actual) return { ok: false, code: "VIEWER_CHANGED" };
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, code: "VIEWER_CHANGED" };
  return { ok: true, tag: actual };
}

/** The 409 body for a refused mutation. Clients must treat every code here as "viewer changed". */
export function viewerRejectionBody(code: ViewerTagRejection) {
  return {
    error: "You are signed in as a different viewer than the one this page was opened for.",
    code,
  };
}

/** True for any rejection code produced by this module. */
export function isViewerRejectionCode(code: unknown): code is ViewerTagRejection {
  return code === "VIEWER_TAG_REQUIRED" || code === "VIEWER_TAG_INVALID" || code === "VIEWER_CHANGED";
}
