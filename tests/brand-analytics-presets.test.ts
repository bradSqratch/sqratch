import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  activePreset,
  brandAnalyticsDateError,
  defaultBrandAnalyticsDates,
  presetRange,
} from "@/lib/commerce/brand-analytics-filters";
import {
  ORDER_ATTRIBUTION_SUPPORTED,
  describeAttributedOrders,
} from "@/lib/commerce/conversion-analytics-client";

const now = new Date("2026-12-11T15:30:00Z");

describe("analytics period presets", () => {
  test("a preset covers the last N UTC days ending today", () => {
    assert.deepEqual(presetRange(7, now), { dateFrom: "2026-12-05", dateTo: "2026-12-11" });
    assert.deepEqual(presetRange(30, now), { dateFrom: "2026-11-12", dateTo: "2026-12-11" });
    assert.deepEqual(presetRange(90, now), { dateFrom: "2026-09-13", dateTo: "2026-12-11" });
  });

  test("every preset is a valid range and 30 days is the page default", () => {
    for (const days of [7, 30, 90] as const) {
      const range = presetRange(days, now);
      assert.equal(brandAnalyticsDateError(range.dateFrom, range.dateTo), null, String(days));
    }
    assert.deepEqual(presetRange(30, now), defaultBrandAnalyticsDates(now));
  });

  test("activePreset recognises exact preset ranges and calls everything else custom", () => {
    assert.equal(activePreset("2026-12-05", "2026-12-11", now), 7);
    assert.equal(activePreset("2026-11-12", "2026-12-11", now), 30);
    assert.equal(activePreset("2026-12-05", "2026-12-10", now), null);
    assert.equal(activePreset("", "", now), null);
  });
});

describe("describeAttributedOrders", () => {
  const shopify = [{ id: "SHOPIFY", orders: 5 }];
  const commerce7 = [{ id: "COMMERCE7", orders: 4 }];

  test("no store orders is stated plainly", () => {
    assert.deepEqual(describeAttributedOrders({ attributedOrders: 0, totalIngestedOrders: 0, storeOrdersByProvider: [] }), {
      value: "0",
      note: "No store orders in this period",
    });
  });

  test("a supported provider with no matches is a real zero with context", () => {
    const view = describeAttributedOrders({ attributedOrders: 0, totalIngestedOrders: 5, storeOrdersByProvider: shopify });
    assert.equal(view.value, "0");
    assert.equal(view.note, "No attributed orders · 5 store orders");
  });

  test("a provider that cannot be attributed is never shown as a bare zero", () => {
    const view = describeAttributedOrders({ attributedOrders: 0, totalIngestedOrders: 4, storeOrdersByProvider: commerce7 });
    assert.equal(view.value, "Not available");
    assert.equal(view.note, "Not available for Commerce7 yet · 4 store orders");
  });

  test("a mix keeps the real attributed number and names the limitation", () => {
    const view = describeAttributedOrders({
      attributedOrders: 2,
      totalIngestedOrders: 9,
      storeOrdersByProvider: [...shopify, ...commerce7],
    });
    assert.equal(view.value, "2");
    assert.match(view.note ?? "", /Commerce7 orders can't be attributed yet/);
  });

  test("attributed orders read as a share of store orders", () => {
    const view = describeAttributedOrders({ attributedOrders: 3, totalIngestedOrders: 5, storeOrdersByProvider: shopify });
    assert.deepEqual(view, { value: "3", note: "of 5 store orders" });
  });
});

describe("attribution capability stays in step with the order normalizers", () => {
  test("Commerce7 is unsupported exactly while its normalizer writes no attribution token", () => {
    const normalizer = readFileSync("src/lib/commerce/providers/commerce7-order-normalizer.ts", "utf8");
    assert.match(normalizer, /attributionToken: null/);
    assert.equal(ORDER_ATTRIBUTION_SUPPORTED.COMMERCE7, false);
    assert.equal(ORDER_ATTRIBUTION_SUPPORTED.SHOPIFY, true);
  });
});

describe("analytics page structure", () => {
  const page = readFileSync("src/app/(withSidebar)/dashboard/brand/analytics/page.tsx", "utf8");

  test("completions are named as events, not people", () => {
    // Video ends are never labelled "completions": a checkpoint lesson only completes after the correct answer.
    assert.ok(!/label="Lesson completions"/.test(page));
    assert.ok(!/Completion events/.test(page));
    assert.match(page, /label="Recorded video finishes"/);
    assert.match(page, /label="Campaign-attributed lesson completions"/);
  });

  test("the overview engagement request never carries a campaign and each report has its own Retry", () => {
    const overviewEffect = page
      .slice(page.indexOf("// Whole-brand engagement"), page.indexOf("// Campaign-filtered engagement"))
      .replace(/\/\/.*$/gm, "");
    assert.ok(!/campaignId/.test(overviewEffect), "overview is whole-brand");
    for (const counter of ["setOverviewReload", "setCampaignReload", "setCommerceReload", "setConversionReload"]) {
      assert.match(page, new RegExp(counter));
    }
  });
});

describe("defensible numbers (section 10)", () => {
  test("attribution is unavailable only when every order in the period is from a provider that cannot attribute", async () => {
    const { isAttributionUnavailable } = await import("@/lib/commerce/conversion-analytics-client");
    assert.equal(isAttributionUnavailable({ totalIngestedOrders: 0, storeOrdersByProvider: [] }), false);
    assert.equal(
      isAttributionUnavailable({ totalIngestedOrders: 3, storeOrdersByProvider: [{ id: "COMMERCE7", orders: 3 }] }),
      true,
    );
    assert.equal(
      isAttributionUnavailable({
        totalIngestedOrders: 4,
        storeOrdersByProvider: [{ id: "COMMERCE7", orders: 3 }, { id: "SHOPIFY", orders: 1 }],
      }),
      false,
    );
    assert.equal(
      isAttributionUnavailable({ totalIngestedOrders: 2, storeOrdersByProvider: [{ id: "SHOPIFY", orders: 2 }] }),
      false,
    );
  });

  test("creator labels separate events from people and scopes", () => {
    const creator = readFileSync("src/app/(withSidebar)/dashboard/creator/analytics/page.tsx", "utf8");
    assert.match(creator, /label="View events"/);
    assert.match(creator, /label="Earned lesson completions"/);
    assert.match(creator, /label="Video finishes"/);
    assert.match(creator, /Your own activity is excluded\./);
    const home = readFileSync("src/app/(withSidebar)/dashboard/page.tsx", "utf8");
    assert.match(home, /title="All-time views"/);
  });
});
