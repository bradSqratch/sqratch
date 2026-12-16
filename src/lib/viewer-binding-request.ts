import prisma from "@/lib/prisma";
import type { ViewerIdentity } from "@/lib/viewer-binding";

/**
 * The viewer the request's cookies resolve to, in the shape the viewer tag is derived from. A
 * member needs no lookup; a guest's tag also depends on the member (if any) its session was
 * last linked to.
 */
export async function resolveBindingViewer(viewer: {
  userId: string | null;
  sessionId: string | null;
}): Promise<ViewerIdentity> {
  if (viewer.userId || !viewer.sessionId) return viewer;
  const session = await prisma.userSession.findUnique({
    where: { id: viewer.sessionId },
    select: { userId: true },
  });
  // A session row that vanished means there is no durable guest identity: no tag matches it.
  if (!session) return { userId: null, sessionId: null };
  return { ...viewer, sessionLinkedUserId: session.userId };
}
