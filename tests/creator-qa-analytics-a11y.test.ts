import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const QA = readFileSync("src/app/(withSidebar)/dashboard/creator/qa/page.tsx", "utf8");
const ANALYTICS = readFileSync("src/app/(withSidebar)/dashboard/creator/analytics/page.tsx", "utf8");

test("creator Q&A shows a labelled filter, question dates, a labelled reply box and readable answers", () => {
  assert.match(QA, /htmlFor="creator-qa-experience"/);
  assert.match(QA, /new Intl\.DateTimeFormat/);
  assert.match(QA, /Number\.isNaN\(date\.getTime\(\)\)/);
  assert.match(QA, /<Textarea[\s\S]*?aria-label=/);
  assert.doesNotMatch(QA, /text-emerald-50/);
});

test("creator analytics reuses the shared presets and exposes accessible chart bars", () => {
  assert.match(ANALYTICS, /from "@\/lib\/commerce\/brand-analytics-filters"/);
  assert.match(ANALYTICS, /role="group" aria-label="Period"/);
  assert.match(ANALYTICS, /aria-pressed=\{selected\}/);
  assert.match(ANALYTICS, /tabIndex=\{0\}\s+role="img"/);
  assert.match(ANALYTICS, /Peak: \{peakClicks\}/);
});
