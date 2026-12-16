/**
 * Applicant-facing copy for the approval-pending page.
 *
 * Only used after authentication (the data comes from /api/me/application-status).
 * The unauthenticated credential-login error never uses this: it stays generic so
 * application status is not disclosed to someone who has not proven who they are.
 */

export type ApplicationDecisionStatus = "PENDING" | "APPROVED" | "REJECTED";

export type ApplicationSummaryState =
  | "loading"
  | "unavailable"
  | "none"
  | "pending"
  | "approved"
  | "rejected";

export type ApplicationSummaryAction = "wait" | "continue" | "contact-support" | "none";

export type ApplicationSummary = {
  state: ApplicationSummaryState;
  eyebrow: string;
  heading: string;
  body: string;
  /** The single next step the page should emphasise. */
  action: ApplicationSummaryAction;
};

type StatusLike = { status: ApplicationDecisionStatus } | null | undefined;

const SUMMARIES: Record<ApplicationSummaryState, ApplicationSummary> = {
  loading: {
    state: "loading",
    eyebrow: "Application status",
    heading: "Checking your application",
    body: "One moment while we load the latest status.",
    action: "none",
  },
  unavailable: {
    state: "unavailable",
    eyebrow: "Application status",
    heading: "Status unavailable",
    body: "We could not load your application status. Try refreshing in a moment.",
    action: "none",
  },
  none: {
    state: "none",
    eyebrow: "Application status",
    heading: "No application found",
    body: "We could not find an application on this account. If you expected one, contact support.",
    action: "contact-support",
  },
  pending: {
    state: "pending",
    eyebrow: "Approval pending",
    heading: "Your application is under review",
    body: "There is nothing else you need to do. You will be notified via email once a decision is made. Until then, your account cannot access the dashboard.",
    action: "wait",
  },
  approved: {
    state: "approved",
    eyebrow: "Approved",
    heading: "Your application was approved",
    body: "Your account is ready. Continue to your dashboard.",
    action: "continue",
  },
  rejected: {
    state: "rejected",
    eyebrow: "Application not approved",
    heading: "Your application was not approved",
    body: "Any reason from the reviewer is shown below. If you have questions or think this is a mistake, contact support.",
    action: "contact-support",
  },
};

/**
 * Collapses the creator and brand application statuses into one page summary.
 * Anything still PENDING wins (a decision is still outstanding), then APPROVED
 * (the applicant has access to something), then REJECTED.
 */
export function summarizeApplications(
  creator: StatusLike,
  brand: StatusLike,
): ApplicationSummary {
  const statuses = [creator?.status, brand?.status].filter(
    (status): status is ApplicationDecisionStatus => Boolean(status),
  );
  if (statuses.length === 0) return SUMMARIES.none;
  if (statuses.includes("PENDING")) return SUMMARIES.pending;
  if (statuses.includes("APPROVED")) return SUMMARIES.approved;
  return SUMMARIES.rejected;
}

/** Neutral copy for before the status has loaded, or when it could not be loaded. */
export function placeholderApplicationSummary(
  phase: "loading" | "unavailable",
): ApplicationSummary {
  return SUMMARIES[phase];
}

/** Human label for a single application status badge. */
export function applicationStatusLabel(status: ApplicationDecisionStatus): string {
  if (status === "PENDING") return "Under review";
  if (status === "APPROVED") return "Approved";
  return "Not approved";
}
