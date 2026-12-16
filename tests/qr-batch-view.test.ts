import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { pickFocusAfterRemoval, shouldShowCreatedBanner } from "@/lib/qr-batch-view";

const batches = [
  { id: "b1" },
  { id: "b2", redemptionStoppedAt: "2026-12-01T00:00:00Z" },
  { id: "b3", archivedAt: "2026-12-01T00:00:00Z" },
  { id: "b4", redemptionStoppedAt: null, archivedAt: null },
];

describe("print banner is checked against the batch as it is now", () => {
  test("shown for a live batch reached from the creation link", () => {
    assert.equal(shouldShowCreatedBanner({ created: "1", batchId: "b1", batches }), true);
    assert.equal(shouldShowCreatedBanner({ created: "1", batchId: "b4", batches }), true);
  });
  test("suppressed once redemptions are stopped, even though the URL still says created", () => {
    assert.equal(shouldShowCreatedBanner({ created: "1", batchId: "b2", batches }), false);
  });
  test("suppressed for an archived batch", () => {
    assert.equal(shouldShowCreatedBanner({ created: "1", batchId: "b3", batches }), false);
  });
  test("suppressed for a missing (deleted or foreign) batch", () => {
    assert.equal(shouldShowCreatedBanner({ created: "1", batchId: "gone", batches }), false);
  });
  test("suppressed without the creation flag or without a batch", () => {
    assert.equal(shouldShowCreatedBanner({ created: "", batchId: "b1", batches }), false);
    assert.equal(shouldShowCreatedBanner({ created: "1", batchId: "", batches }), false);
    assert.equal(shouldShowCreatedBanner({ created: "0", batchId: "b1", batches }), false);
  });
  test("reappears only if the batch is live again AND the flag is still in the URL", () => {
    const resumed = batches.map((b) => (b.id === "b2" ? { id: "b2" } : b));
    assert.equal(shouldShowCreatedBanner({ created: "1", batchId: "b2", batches: resumed }), true);
    assert.equal(shouldShowCreatedBanner({ created: "", batchId: "b2", batches: resumed }), false);
  });
});

describe("focus after a row is deleted", () => {
  const ids = ["a", "b", "c"];
  test("moves to the next surviving row", () => {
    assert.equal(pickFocusAfterRemoval(ids, "a"), "b");
    assert.equal(pickFocusAfterRemoval(ids, "b"), "c");
  });
  test("moves to the previous row when the last one is removed", () => {
    assert.equal(pickFocusAfterRemoval(ids, "c"), "b");
  });
  test("has no target when it was the only row, or the id is unknown", () => {
    assert.equal(pickFocusAfterRemoval(["a"], "a"), null);
    assert.equal(pickFocusAfterRemoval(ids, "zzz"), null);
  });
});

describe("dialog focus wiring", () => {
  const dialog = readFileSync("src/components/confirm-destructive.tsx", "utf8");
  const page = readFileSync("src/app/(withSidebar)/dashboard/brand/qr-batches/page.tsx", "utf8");
  test("the dialog only takes over focus when a returnFocus target is supplied", () => {
    assert.match(dialog, /onCloseAutoFocus=\{\s*returnFocus/);
    assert.match(dialog, /: undefined/);
  });
  test("both row dialogs return focus, and a delete falls back to a neighbour or the list heading", () => {
    assert.equal((page.match(/returnFocus=\{/g) ?? []).length, 2);
    assert.match(page, /batchesHeading\.current\)\?\.focus\(\)/);
  });
});
