import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const rewards = readFileSync("src/app/(withSidebar)/dashboard/brand/rewards/page.tsx", "utf8");
const analytics = readFileSync("src/app/(withSidebar)/dashboard/brand/analytics/page.tsx", "utf8");

test("Brand Rewards product picker: labelled search filters by name and never changes selection", () => {
  assert.match(rewards, /aria-label="Search products"/);
  assert.match(rewards, /productQueryText\s*\n?\s*\?\s*products\.filter\(\(product\) => product\.title\.toLowerCase\(\)\.includes\(productQueryText\)\)/);
  assert.match(rewards, /visibleProducts\.map\(\(product\) => \(/);
  assert.match(rewards, /No products match/);
  // Chips are derived from the saved selection, not from the filtered list.
  assert.match(rewards, /form\.selectedProductGids\.map\(\(gid\) => \(\{/);
  assert.match(rewards, /aria-label=\{`Remove \$\{item\.title\} from selection`\}/);
  assert.match(rewards, /selectedProductGids: current\.selectedProductGids\.filter\(\(selected\) => selected !== gid\)/);
});

test("Brand analytics: totals stay outside, conversion and click detail tables fold under labelled disclosures", () => {
  assert.match(analytics, /function TableDisclosure\(/);
  assert.match(analytics, /<summary /);
  assert.match(analytics, /View table: \{title\}/);
  for (const title of ["By campaign", "Clicks per day", "Attributed conversions per day"]) {
    assert.ok(analytics.includes(`<TableDisclosure title="${title}"`), `${title} is folded`);
  }
  for (const title of ["ENTRY_CAMPAIGN_BREAKDOWN_TITLE", "PRODUCT_CAMPAIGN_BREAKDOWN_TITLE", "PRODUCT_BREAKDOWN_TITLE", "title"]) {
    assert.ok(analytics.includes(`disclosureTitle={${title}}`) || analytics.includes(`<TableDisclosure title={${title}}`), `${title} is folded`);
  }
  // Native disclosures keep the table in the DOM; the scroll wrappers are unchanged.
  assert.match(analytics, /max-h-80 overflow-auto/);
  assert.match(analytics, /max-h-80 overflow-y-auto/);
  // The truncation caveat for clicks per day stays visible outside the fold.
  assert.match(analytics, /Incomplete: this range exceeded the sampling limit/);
});
