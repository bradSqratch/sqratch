import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The real check is the browser matrix (320/390/430/768/1440, light and dark, Chromium and
// WebKit: document width equals the viewport with the list open and closed). These pins keep the
// constraints that matrix depends on from being edited away.
const source = readFileSync("src/components/brand/searchable-option-select.tsx", "utf8");

test("the trigger may shrink below its desktop width on narrow screens and the label never shrinks", () => {
  assert.match(source, /min-w-0 flex-1 truncate[^"]*sm:min-w-\[220px\] sm:max-w-\[280px\] sm:flex-none/);
  assert.match(source, /className="shrink-0">\{label\}/);
});

test("the options panel is bounded by its row on narrow screens, never by a fixed width that can pass the viewport", () => {
  assert.match(source, /absolute left-0 top-11 z-30 w-full sm:w-\[min\(320px,calc\(100vw-2rem\)\)\]/);
});

test("no global overflow clipping is used to hide the overflow", () => {
  assert.doesNotMatch(source, /overflow-x-hidden/);
});
