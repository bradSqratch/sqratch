import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

const page = readFileSync("src/app/(withSidebar)/dashboard/points/page.tsx", "utf8");
const shopify = readFileSync("src/components/rewards/shopify-rewards-client.tsx", "utf8");
const commerce7 = readFileSync("src/components/rewards/commerce7-rewards-client.tsx", "utf8");
const rewardsToClaim = readFileSync("src/components/rewards/rewards-to-claim.tsx", "utf8");

describe("points page", () => {
  test("the balance appears once, as the hero, with how to earn more", () => {
    assert.equal((page.match(/totals\.spendablePoints/g) ?? []).length, 2, "hero number and its plural label only");
    assert.match(page, /How to earn points/);
    assert.doesNotMatch(page, /Current Balance|Lifetime Earned|Lifetime Spent|Lifetime Refunded/);
  });

  test("mining is not advertised", () => {
    assert.doesNotMatch(page, /Mining coming soon|mint/i);
  });

  test("rewards come before the activity list, and activity carries one compact summary", () => {
    assert.ok(page.indexOf("Rewards you can claim") < page.indexOf(">Points activity</h2>"));
    assert.match(page, /Earned \{totals\.lifetimeEarnedPoints\} &middot; Spent/);
    assert.match(page, /Spending points doesn&apos;t reduce your lifetime earnings\./);
  });

  test("provider reward sections no longer repeat the balance", () => {
    assert.doesNotMatch(shopify, /Current points/);
    assert.match(shopify, /Shopify store rewards/);
    assert.match(page, /<RewardsToClaim userKey=\{session\.user\.id\} \/>/);
    assert.match(rewardsToClaim, /<Commerce7RewardsClient[^>]*showPoints=\{false\}/);
    assert.match(commerce7, /showPoints = true/);
  });
});
