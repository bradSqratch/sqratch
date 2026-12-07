import type { Prisma } from "@prisma/client";

/**
 * Closed set of audited admin actions. Audit rows are append-only: this module
 * only ever creates them, and no code path updates or deletes an AdminAuditEvent.
 */
export const ADMIN_AUDIT_ACTIONS = [
  "APPROVAL_BRAND_APPROVED",
  "APPROVAL_BRAND_REJECTED",
  "APPROVAL_CREATOR_APPROVED",
  "APPROVAL_CREATOR_REJECTED",
  "USER_CREATED",
  "USER_ROLE_CHANGED",
  "USER_ACTIVATED",
  "USER_DEACTIVATED",
  "USER_EMAIL_TRANSFERRED",
  "USER_DELETED",
  "legacy_reward_claim.grant",
  "legacy_reward_claim.decline",
  "legacy_reward_claim.supersede",
] as const;
export type AdminAuditAction = (typeof ADMIN_AUDIT_ACTIONS)[number];

export const ADMIN_AUDIT_TARGET_TYPES = ["USER", "BRAND_REQUEST", "CREATOR_REQUEST", "LegacyRewardClaim"] as const;
export type AdminAuditTargetType = (typeof ADMIN_AUDIT_TARGET_TYPES)[number];

/** before/after hold only role, active state, request status and ids: never emails, names or notes. */
export type AdminAuditState = {
  role?: string;
  isActive?: boolean;
  status?: string;
  userId?: string;
  brandId?: string;
  /** Reward claims: ids and the amount only, never learner names or emails. */
  lessonId?: string;
  points?: number;
  pointTransactionId?: string;
};

/** Writes one audit event through the caller's transaction so it commits or rolls back with the mutation. */
export async function recordAdminAudit(
  tx: Prisma.TransactionClient,
  event: {
    actorId: string;
    action: AdminAuditAction;
    targetType: AdminAuditTargetType;
    targetId: string;
    before?: AdminAuditState | null;
    after?: AdminAuditState | null;
    /** Applicant-facing reason only (never an internal note). */
    reason?: string | null;
  },
) {
  await tx.adminAuditEvent.create({
    data: {
      actorId: event.actorId,
      action: event.action,
      targetType: event.targetType,
      targetId: event.targetId,
      before: event.before ?? undefined,
      after: event.after ?? undefined,
      reason: event.reason ?? null,
    },
  });
}
