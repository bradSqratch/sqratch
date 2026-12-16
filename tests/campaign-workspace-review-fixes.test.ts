import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(path, "utf8");

test("the 'Batch created' banner is cleared whenever the batch or campaign selection changes", () => {
  const page = read("src/app/(withSidebar)/dashboard/brand/qr-batches/page.tsx");
  const batchChanges = page.match(/setUrlFilters\(\{[^}]*batchId:[^}]*\}\)/g) ?? [];
  assert.ok(batchChanges.length >= 5);
  for (const call of batchChanges) assert.match(call, /created: ""/, call);
});

test("dialog clicks inside a batch row cannot select the row", () => {
  const page = read("src/app/(withSidebar)/dashboard/brand/qr-batches/page.tsx");
  assert.match(page, /<span onClick=\{\(event\) => event\.stopPropagation\(\)\}>\s*<ConfirmDestructive/);
});

test("saving an edited campaign refreshes the workspace header and readiness strip, and the notice expires on edit", () => {
  const form = read("src/components/brand/campaign-form.tsx");
  const header = read("src/components/brand/campaign-workspace-header.tsx");
  assert.match(form, /window\.dispatchEvent\(new Event\(CAMPAIGN_SAVED_EVENT\)\)/);
  assert.match(header, /addEventListener\(CAMPAIGN_SAVED_EVENT/);
  assert.match(header, /refreshKey=\{`\$\{pathname\}:\$\{savedTick\}`\}/);
  assert.match(form, /if \(notice && snapshotOf\(form\) !== baseline\) setNotice\(null\)/);
});
