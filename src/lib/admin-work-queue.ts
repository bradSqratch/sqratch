/**
 * Pure ranking of the Operations report into a work queue: what needs a person first.
 *
 * Order: needs attention (something is broken or stuck), then could not be loaded,
 * then waiting (normal backlog), then clear. Within a group the section with the
 * oldest waiting item comes first. No I/O and no data beyond counts and ages.
 */
export type OperationsBacklog = { count: number; oldestAgeMs: number | null };

export type OperationsReportShape = {
  welcomeEmails: { pending: OperationsBacklog; staleSending: OperationsBacklog; failed: OperationsBacklog } | null;
  rewards: {
    shopifyReconciliation: OperationsBacklog;
    shopifyManualReview: OperationsBacklog;
    commerce7: {
      outstanding: OperationsBacklog;
      awaitingCustomerOrStore: OperationsBacklog;
      retriesExhausted: OperationsBacklog;
      manualReview: OperationsBacklog;
    };
  } | null;
  connections: { staleSyncCount: number; list: unknown[] } | null;
  approvals: { creator: OperationsBacklog; brand: OperationsBacklog } | null;
  stagedAssets: { stagedOverdue: OperationsBacklog; cleanupClaimed: OperationsBacklog; cleanupExhausted: OperationsBacklog } | null;
};

export type OperationsSectionId = "approvals" | "welcomeEmails" | "rewards" | "connections" | "stagedAssets";
export type OperationsSeverity = "attention" | "unavailable" | "waiting" | "clear";

export type RankedSection = { id: OperationsSectionId; severity: OperationsSeverity; oldestAgeMs: number };

const GROUP_ORDER: Record<OperationsSeverity, number> = { attention: 0, unavailable: 1, waiting: 2, clear: 3 };

function total(backlogs: OperationsBacklog[]): number {
  return backlogs.reduce((sum, backlog) => sum + backlog.count, 0);
}

function oldest(backlogs: OperationsBacklog[]): number {
  return backlogs.reduce((max, backlog) => (backlog.count > 0 ? Math.max(max, backlog.oldestAgeMs ?? 0) : max), 0);
}

function classify(attention: OperationsBacklog[], routine: OperationsBacklog[]): { severity: OperationsSeverity; oldestAgeMs: number } {
  if (total(attention) > 0) return { severity: "attention", oldestAgeMs: oldest(attention) };
  if (total(routine) > 0) return { severity: "waiting", oldestAgeMs: oldest(routine) };
  return { severity: "clear", oldestAgeMs: 0 };
}

export function rankOperationsSections(report: OperationsReportShape): RankedSection[] {
  const sections: RankedSection[] = [];
  const unavailable = (id: OperationsSectionId) => sections.push({ id, severity: "unavailable", oldestAgeMs: 0 });

  if (!report.approvals) unavailable("approvals");
  else sections.push({ id: "approvals", ...classify([], [report.approvals.creator, report.approvals.brand]) });

  if (!report.welcomeEmails) unavailable("welcomeEmails");
  else
    sections.push({
      id: "welcomeEmails",
      ...classify([report.welcomeEmails.staleSending, report.welcomeEmails.failed], [report.welcomeEmails.pending]),
    });

  if (!report.rewards) unavailable("rewards");
  else {
    const c7 = report.rewards.commerce7;
    sections.push({
      id: "rewards",
      ...classify(
        [report.rewards.shopifyManualReview, c7.retriesExhausted, c7.manualReview],
        [report.rewards.shopifyReconciliation, c7.outstanding, c7.awaitingCustomerOrStore],
      ),
    });
  }

  if (!report.connections) unavailable("connections");
  else {
    const needsAttention = report.connections.list.length > 0 || report.connections.staleSyncCount > 0;
    sections.push({ id: "connections", severity: needsAttention ? "attention" : "clear", oldestAgeMs: 0 });
  }

  if (!report.stagedAssets) unavailable("stagedAssets");
  else
    sections.push({
      id: "stagedAssets",
      ...classify([report.stagedAssets.cleanupExhausted], [report.stagedAssets.stagedOverdue, report.stagedAssets.cleanupClaimed]),
    });

  // Stable: a tie keeps the report's own order.
  return sections
    .map((section, index) => ({ section, index }))
    .sort(
      (a, b) =>
        GROUP_ORDER[a.section.severity] - GROUP_ORDER[b.section.severity] ||
        b.section.oldestAgeMs - a.section.oldestAgeMs ||
        a.index - b.index,
    )
    .map(({ section }) => section);
}
