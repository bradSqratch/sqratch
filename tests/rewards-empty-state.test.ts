import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { shouldShowEmptyRewards } from "../src/lib/rewards-empty-state";

const empty = { resolved: true, count: 0, hadError: false };

describe("shouldShowEmptyRewards", () => {
  test("shows only when every source resolved empty without an error", () => {
    assert.equal(shouldShowEmptyRewards([empty, empty]), true);
  });
  test("waits while any source is still loading", () => {
    assert.equal(shouldShowEmptyRewards([empty, { resolved: false, count: 0, hadError: false }]), false);
  });
  test("never claims emptiness when a source failed", () => {
    assert.equal(shouldShowEmptyRewards([empty, { resolved: true, count: 0, hadError: true }]), false);
  });
  test("stays hidden when any source has rewards", () => {
    assert.equal(shouldShowEmptyRewards([empty, { resolved: true, count: 2, hadError: false }]), false);
  });
  test("no sources is not empty", () => {
    assert.equal(shouldShowEmptyRewards([]), false);
  });
});

describe("rewards load failures and copy", () => {
  const shopify = readFileSync("src/components/rewards/shopify-rewards-client.tsx", "utf8");
  const profile = readFileSync("src/app/(withSidebar)/profile/page.tsx", "utf8");
  test("the Shopify card retries a failed load and never reports it as empty", () => {
    assert.match(shopify, /loadFailed \|\| hideEmptyState \? null/);
    assert.match(shopify, /onClick=\{\(\) => void loadRewards\(\)\}/);
  });
  test("a failed copy shows an inline alert instead of throwing", () => {
    assert.match(shopify, /Couldn&apos;t copy\. Select the code and copy it manually\./);
  });
  test("profile does not render the editable form without a loaded profile", () => {
    assert.match(profile, /\) : !profile \? \(/);
    assert.match(profile, /if \(!profile\) \{\s*return;\s*\}/);
    assert.match(profile, /disabled=\{saving \|\| !profile\}/);
  });
});
