import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  buildBrandOptions,
  isBrandSelectionValid,
  type AdminBrandOptionInput,
} from "@/lib/admin-brand-options";

const one: AdminBrandOptionInput[] = [{ id: "b1", name: "Acme" }];
const many: AdminBrandOptionInput[] = [
  { id: "b1", name: "Acme" },
  { id: "b2", name: "Globex" },
  { id: "b3", name: "Initech" },
];

/** The option the browser would display for a given bound value. */
function displayedOption(options: ReturnType<typeof buildBrandOptions>, value: string) {
  return options.find((option) => option.value === value);
}

describe("buildBrandOptions", () => {
  test("first option is the disabled empty placeholder", () => {
    const options = buildBrandOptions(many);
    assert.deepEqual(options[0], { value: "", label: "Choose a brand", disabled: true });
  });

  test("single brand yields placeholder plus one enabled option", () => {
    const options = buildBrandOptions(one);
    assert.equal(options.length, 2);
    assert.deepEqual(options[1], { value: "b1", label: "Acme", disabled: false });
  });

  test("several brands keep order and are all enabled", () => {
    const options = buildBrandOptions(many);
    assert.equal(options.length, 4);
    assert.deepEqual(
      options.slice(1).map((option) => [option.value, option.label, option.disabled]),
      [
        ["b1", "Acme", false],
        ["b2", "Globex", false],
        ["b3", "Initech", false],
      ],
    );
  });

  test("no brands yields only the disabled placeholder", () => {
    assert.deepEqual(buildBrandOptions([]), [
      { value: "", label: "Choose a brand", disabled: true },
    ]);
  });

  test("the option displayed for brandId always has value equal to brandId", () => {
    const options = buildBrandOptions(many);
    for (const brandId of ["", "b1", "b2", "b3"]) {
      const shown = displayedOption(options, brandId);
      assert.ok(shown, `no option for brandId ${JSON.stringify(brandId)}`);
      assert.equal(shown.value, brandId);
    }
  });

  test("reset value \"\" selects the disabled placeholder, not a brand", () => {
    const options = buildBrandOptions(one);
    const shown = displayedOption(options, "");
    assert.equal(shown?.label, "Choose a brand");
    assert.equal(shown?.disabled, true);
  });
});

describe("isBrandSelectionValid", () => {
  test("false for empty brandId, even with a single brand", () => {
    assert.equal(isBrandSelectionValid("", one), false);
    assert.equal(isBrandSelectionValid("", many), false);
  });

  test("false for an id not in the brand list", () => {
    assert.equal(isBrandSelectionValid("missing", many), false);
    assert.equal(isBrandSelectionValid("b1", []), false);
  });

  test("true for a listed id", () => {
    assert.equal(isBrandSelectionValid("b1", one), true);
    assert.equal(isBrandSelectionValid("b3", many), true);
  });
});
