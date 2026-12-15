import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { groupShopProducts } from "@/lib/commerce/shop-grouping";

const item = (id: string, source: string, campaign: string | null = null) => ({
  id,
  source,
  productCampaign: campaign ? { id: `c-${campaign}`, name: campaign } : null,
});

describe("groupShopProducts", () => {
  test("campaign products are featured, everything else follows in the same order", () => {
    const grouped = groupShopProducts([
      item("a", "BRAND_STOREFRONT"),
      item("b", "CAMPAIGN_PRODUCT", "Spring"),
      item("c", "BRAND_STOREFRONT"),
    ]);
    assert.deepEqual(grouped.featured.map((group) => group.items.map((p) => p.id)), [["b"]]);
    assert.deepEqual(grouped.more.map((p) => p.id), ["a", "c"]);
  });

  test("featured products are grouped by campaign in first-seen order", () => {
    const grouped = groupShopProducts([
      item("a", "CAMPAIGN_PRODUCT", "Spring"),
      item("b", "CAMPAIGN_PRODUCT", "Autumn"),
      item("c", "CAMPAIGN_PRODUCT", "Spring"),
    ]);
    assert.deepEqual(grouped.featured.map((group) => [group.campaign, group.items.map((p) => p.id)]), [
      ["Spring", ["a", "c"]],
      ["Autumn", ["b"]],
    ]);
  });

  test("a product appearing twice is shown once, in its first position", () => {
    const grouped = groupShopProducts([item("a", "BRAND_STOREFRONT"), item("a", "CAMPAIGN_PRODUCT", "Spring")]);
    assert.deepEqual(grouped.more.map((p) => p.id), ["a"]);
    assert.equal(grouped.featured.length, 0);
  });

  test("an empty catalog is two empty sections", () => {
    assert.deepEqual(groupShopProducts([]), { featured: [], more: [] });
  });
});

describe("shop page layout", () => {
  const shop = readFileSync("src/components/experience/shop-client.tsx", "utf8");

  test("products come before rewards, and the per-card source and campaign labels are gone", () => {
    assert.ok(shop.indexOf("groupShopProducts(") > -1);
    assert.ok(shop.indexOf("Use your points") > shop.indexOf("Load more products"));
    assert.doesNotMatch(shop, /Campaign product|Brand storefront"|Campaign: \{/);
    assert.match(shop, /See price in store/);
  });

  test("rewards live in a disclosure that mounts them on first open and keeps them mounted", () => {
    // Never fetched before the visitor opens the section; once opened they stay mounted (hidden when
    // collapsed) so toggling does not refetch or lose state.
    assert.match(shop, /if \(open\) setRewardsVisited\(true\)/);
    assert.match(shop, /rewardsVisited \? \(/);
    assert.match(shop, /<CollapsibleContent forceMount>/);
  });

  test("click handling and pagination are untouched", () => {
    assert.match(shop, /handleOpenProduct\(product\)/);
    assert.match(shop, /Load more products/);
    assert.match(shop, /void fetchPage\(null\)/);
  });
});
