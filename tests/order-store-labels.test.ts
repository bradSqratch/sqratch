import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildStoreLabels, describeOrderStore } from "../src/lib/commerce/order-list-view";

const conn = (connectionId: string, displayName: string | null, externalAccountId: string) => ({ connectionId, displayName, externalAccountId });

test("store labels use the display name and fall back to the account id", () => {
  const labels = buildStoreLabels([conn("a", "Acme Wines", "acme.myshopify.com"), conn("b", "  ", "tenant-b")]);
  assert.equal(labels.get("a"), "Acme Wines");
  assert.equal(labels.get("b"), "tenant-b");
});

test("two stores with the same display name stay distinguishable", () => {
  const labels = buildStoreLabels([conn("a", "Acme", "one.myshopify.com"), conn("b", "Acme", "two.myshopify.com"), conn("c", "Other", "o")]);
  assert.equal(labels.get("a"), "Acme (one.myshopify.com)");
  assert.equal(labels.get("b"), "Acme (two.myshopify.com)");
  assert.equal(labels.get("c"), "Other");
});

test("order detail shows provider, store name and account id without repeating or leaving blanks", () => {
  assert.equal(describeOrderStore({ providerLabel: "Commerce7", connectionDisplayName: "Acme Winery", connectionExternalAccountId: "acme-tenant" }), "Commerce7 — Acme Winery (acme-tenant)");
  assert.equal(describeOrderStore({ providerLabel: "Shopify", connectionDisplayName: "", connectionExternalAccountId: "a.myshopify.com" }), "Shopify — a.myshopify.com");
  assert.equal(describeOrderStore({ providerLabel: "Shopify", connectionDisplayName: "a.myshopify.com", connectionExternalAccountId: "a.myshopify.com" }), "Shopify — a.myshopify.com");
  assert.equal(describeOrderStore({ providerLabel: "Shopify" }), "Shopify");
});

test("the list shows the store per row for multi-store brands and keeps the Store filter", () => {
  const list = readFileSync("src/app/(withSidebar)/dashboard/brand/commerce/orders/BrandCommerceOrdersClient.tsx", "utf8");
  assert.match(list, /buildStoreLabels\(connections\)/);
  assert.match(list, /connections\.length > 1 \? allStoreLabels/);
  assert.match(list, /storeName=\{storeNames\.get\(row\.connectionId\) \?\? null\}/);
  assert.match(list, /<option value="">All stores<\/option>/);
  assert.match(list, /params\.set\("connectionId", filters\.connectionId\)/);
  const detail = readFileSync("src/app/(withSidebar)/dashboard/brand/commerce/orders/[orderId]/OrderDetailClient.tsx", "utf8");
  assert.match(detail, /describeOrderStore\(/);
});
