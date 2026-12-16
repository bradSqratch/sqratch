import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { filterBrands, type AdminBrandSearchInput } from "@/lib/admin-brand-search";

const brands: AdminBrandSearchInput[] = [
  {
    name: "Acme Wines",
    slug: "acme-wines",
    connections: [{ provider: "SHOPIFY", externalAccountLabel: "acme-store.myshopify.com" }],
  },
  {
    name: "Globex",
    slug: "globex",
    connections: [{ provider: "COMMERCE7", externalAccountLabel: "Globex Cellar" }],
  },
  { name: "Initech", slug: "initech", connections: [] },
];

const names = (result: AdminBrandSearchInput[]) => result.map((brand) => brand.name);

describe("filterBrands", () => {
  test("an empty or whitespace query returns every brand", () => {
    assert.deepEqual(names(filterBrands(brands, "")), ["Acme Wines", "Globex", "Initech"]);
    assert.deepEqual(names(filterBrands(brands, "   ")), ["Acme Wines", "Globex", "Initech"]);
  });

  test("matches the brand name case-insensitively", () => {
    assert.deepEqual(names(filterBrands(brands, "ACME")), ["Acme Wines"]);
    assert.deepEqual(names(filterBrands(brands, "  glob  ")), ["Globex"]);
  });

  test("matches the slug, with or without a leading slash", () => {
    assert.deepEqual(names(filterBrands(brands, "initech")), ["Initech"]);
    assert.deepEqual(names(filterBrands(brands, "/globex")), ["Globex"]);
  });

  test("matches the connected store or account name", () => {
    assert.deepEqual(names(filterBrands(brands, "myshopify")), ["Acme Wines"]);
    assert.deepEqual(names(filterBrands(brands, "cellar")), ["Globex"]);
  });

  test("matches the provider display name", () => {
    assert.deepEqual(names(filterBrands(brands, "commerce7")), ["Globex"]);
    assert.deepEqual(names(filterBrands(brands, "shopify")), ["Acme Wines"]);
  });

  test("returns an empty list when nothing matches", () => {
    assert.deepEqual(filterBrands(brands, "no such brand"), []);
  });

  test("keeps the original order and does not mutate the input", () => {
    const copy = [...brands];
    assert.deepEqual(names(filterBrands(brands, "e")), ["Acme Wines", "Globex", "Initech"]);
    assert.deepEqual(brands, copy);
  });

  test("works for brands without a connections list", () => {
    assert.deepEqual(names(filterBrands([{ name: "Solo", slug: "solo" }], "solo")), ["Solo"]);
  });
});
