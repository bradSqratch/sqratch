import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { rankOperationsSections, type OperationsReportShape } from "@/lib/admin-work-queue";

const none = { count: 0, oldestAgeMs: null };
const some = (count: number, oldestAgeMs: number) => ({ count, oldestAgeMs });

function report(overrides: Partial<OperationsReportShape> = {}): OperationsReportShape {
  return {
    approvals: { creator: none, brand: none },
    welcomeEmails: { pending: none, staleSending: none, failed: none },
    rewards: {
      shopifyReconciliation: none,
      shopifyManualReview: none,
      commerce7: { outstanding: none, awaitingCustomerOrStore: none, retriesExhausted: none, manualReview: none },
    },
    connections: { staleSyncCount: 0, list: [] },
    stagedAssets: { stagedOverdue: none, cleanupClaimed: none, cleanupExhausted: none },
    ...overrides,
  };
}

const ids = (value: OperationsReportShape) => rankOperationsSections(value).map((section) => `${section.id}:${section.severity}`);

describe("rankOperationsSections", () => {
  test("a fully clear report ranks everything clear, in the report's own order", () => {
    assert.deepEqual(ids(report()), [
      "approvals:clear", "welcomeEmails:clear", "rewards:clear", "connections:clear", "stagedAssets:clear",
    ]);
  });

  test("attention comes before unavailable, then waiting, then clear", () => {
    const value = report({
      approvals: { creator: some(2, 1000), brand: none },
      welcomeEmails: null,
      connections: { staleSyncCount: 0, list: [{}] },
    });
    assert.deepEqual(ids(value), [
      "connections:attention", "welcomeEmails:unavailable", "approvals:waiting", "rewards:clear", "stagedAssets:clear",
    ]);
  });

  test("within a group the oldest waiting item leads", () => {
    const value = report({
      approvals: { creator: some(1, 5_000), brand: none },
      welcomeEmails: { pending: some(3, 90_000), staleSending: none, failed: none },
    });
    assert.deepEqual(ids(value).slice(0, 2), ["welcomeEmails:waiting", "approvals:waiting"]);
  });

  test("stuck or failed work is attention, but ordinary backlog is only waiting", () => {
    assert.equal(rankOperationsSections(report({ welcomeEmails: { pending: some(9, 1), staleSending: none, failed: none } }))[0].severity, "waiting");
    assert.equal(rankOperationsSections(report({ welcomeEmails: { pending: none, staleSending: none, failed: some(1, 1) } }))[0].severity, "attention");
    assert.equal(
      rankOperationsSections(report({ stagedAssets: { stagedOverdue: none, cleanupClaimed: none, cleanupExhausted: some(1, 1) } }))[0].id,
      "stagedAssets",
    );
  });

  test("a stale sync alone puts connections in attention", () => {
    assert.equal(rankOperationsSections(report({ connections: { staleSyncCount: 2, list: [] } }))[0].id, "connections");
  });
});
