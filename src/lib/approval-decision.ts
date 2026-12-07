export const DECISION_REASON_MAX = 1000;
export const DECISION_NOTE_MAX = 2000;

/**
 * `reason` is applicant-facing; `internalNote` is admin-only. Rejection needs a
 * non-empty reason; approvals accept old clients that send only `reason`.
 */
export function parseDecisionText(
  body: unknown,
  action: "approve" | "reject",
): { reason: string | null; internalNote: string | null } | { error: string } {
  const source = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const reason = String(source.reason ?? "").trim() || null;
  const internalNote = String(source.internalNote ?? "").trim() || null;
  if (action === "reject" && !reason) return { error: "A reason is required to reject a request." };
  if (reason && reason.length > DECISION_REASON_MAX) return { error: `Reason must be ${DECISION_REASON_MAX} characters or fewer.` };
  if (internalNote && internalNote.length > DECISION_NOTE_MAX) return { error: `Internal note must be ${DECISION_NOTE_MAX} characters or fewer.` };
  return { reason, internalNote };
}
