import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { nextActiveOptionIndex } from "../src/components/brand/searchable-option-select";

test("listbox keys move the highlighted option within bounds", () => {
  assert.equal(nextActiveOptionIndex(-1, "ArrowDown", 3), 0);
  assert.equal(nextActiveOptionIndex(0, "ArrowDown", 3), 1);
  assert.equal(nextActiveOptionIndex(2, "ArrowDown", 3), 2, "ArrowDown stops at the last option");
  assert.equal(nextActiveOptionIndex(-1, "ArrowUp", 3), 2, "ArrowUp from nothing highlights the last option");
  assert.equal(nextActiveOptionIndex(1, "ArrowUp", 3), 0);
  assert.equal(nextActiveOptionIndex(0, "ArrowUp", 3), 0, "ArrowUp stops at the first option");
  assert.equal(nextActiveOptionIndex(1, "Home", 3), 0);
  assert.equal(nextActiveOptionIndex(0, "End", 3), 2);
});

test("non-navigation keys and empty lists are not handled", () => {
  assert.equal(nextActiveOptionIndex(0, "a", 3), null);
  assert.equal(nextActiveOptionIndex(0, "Enter", 3), null);
  assert.equal(nextActiveOptionIndex(0, "Escape", 3), null);
  assert.equal(nextActiveOptionIndex(-1, "ArrowDown", 0), null);
  assert.equal(nextActiveOptionIndex(-1, "End", 0), null);
});

test("picker exposes combobox, listbox and option semantics with active descendant", () => {
  const source = readFileSync("src/components/brand/searchable-option-select.tsx", "utf8");
  assert.match(source, /role="combobox"/);
  assert.match(source, /aria-activedescendant=\{active >= 0 \? optionId\(active\) : undefined\}/);
  assert.match(source, /role="listbox"/);
  assert.match(source, /role="option"/);
  assert.match(source, /aria-selected=\{selected\}/);
  assert.match(source, /if \(event\.key === "Escape"\) close\(\);/);
  assert.match(source, /choose\(options\[active\]\)/);
});

test("picker still fetches the same options endpoint with the same parameters", () => {
  const source = readFileSync("src/components/brand/searchable-option-select.tsx", "utf8");
  assert.match(source, /\/api\/brand\/qr-batches\/options\?\$\{search\.toString\(\)\}/);
  assert.match(source, /search\.set\("q", query\.trim\(\)\)/);
});
