import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { summarizeLesson } from "../src/lib/creator-lesson-summary";

test("summarizeLesson reports access, points, products and checkpoint status", () => {
  const summary = summarizeLesson(
    { completionPointsReward: 1, participationPolicy: "CHECKPOINT", productLinks: [{}, {}] },
    "PRIVATE",
  );
  assert.deepEqual(summary, {
    accessLabel: "Private",
    pointsLabel: "1 point",
    productsLabel: "2 products",
    checkpoint: true,
    checkpointLabel: "Checkpoint",
  });
});

test("summarizeLesson treats legacy or missing policy as standard", () => {
  const legacy = summarizeLesson(
    { completionPointsReward: 0, participationPolicy: "LEGACY_SELF_REPORTED", productLinks: [] },
    "PUBLIC",
  );
  assert.equal(legacy.checkpointLabel, "Standard");
  assert.equal(legacy.accessLabel, "Public");
  assert.equal(legacy.pointsLabel, "0 points");
  assert.equal(legacy.productsLabel, "0 products");
  assert.equal(summarizeLesson({ completionPointsReward: 5, productLinks: [{}] }, "PUBLIC").checkpoint, false);
});

test("lessons page lists lessons before the add form and lazy-loads heavy editors", () => {
  const source = readFileSync("src/app/(withSidebar)/dashboard/creator/courses/[id]/lessons/page.tsx", "utf8");
  assert.ok(source.indexOf("data.lessons.map") < source.indexOf("<h2 className=\"text-xl font-semibold\">Add lesson"));
  assert.match(source, /Back to courses/);
  assert.match(source, /dynamic\(\s*\(\) =>\s*import\("@\/components\/creator\/lesson-checkpoint-editor"\)/);
  assert.match(source, /dynamic\(\s*\(\) =>\s*import\("@\/components\/creator\/lesson-product-links-section"\)/);
  assert.match(source, /ssr: false/);
  assert.match(source, /<LessonProductLinksSection/);
  assert.match(source, /<LessonCheckpointEditor/);
  assert.match(source, /Remove selected/);
  assert.match(source, /htmlFor=\{videoSourceId\}/);
});
