import "./env-setup";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CommerceProvider } from "@prisma/client";
import { brandCommerceOrdersGetImpl } from "../src/app/api/brand/commerce/orders/route";
import {
  ORDER_ATTRIBUTION_SUPPORTED,
  classifyOrderAttribution,
  providerSupportsOrderAttribution,
  summarizeOrderAttribution,
} from "../src/lib/commerce/order-attribution";
import {
  buildAttributionWhere,
  normalizeAttributionFilter,
} from "../src/lib/commerce/order-list";
import { isAttributionUnavailable } from "../src/lib/commerce/conversion-analytics-client";
import type { BrandAdminContext } from "../src/lib/brand-auth";

describe("provider attribution capability", () => {
  test("every CommerceProvider has an explicit, reviewed answer", () => {
    for (const provider of Object.values(CommerceProvider)) {
      assert.equal(typeof ORDER_ATTRIBUTION_SUPPORTED[provider], "boolean", `${provider} must be listed`);
    }
  });
  test("Shopify attributes, Commerce7 does not, and an unknown provider fails closed", () => {
    assert.equal(providerSupportsOrderAttribution("SHOPIFY"), true);
    assert.equal(providerSupportsOrderAttribution("COMMERCE7"), false);
    assert.equal(providerSupportsOrderAttribution("SOMETHING_NEW"), false);
  });
  test("the analytics helper reads the same table", () => {
    assert.equal(
      isAttributionUnavailable({
        totalIngestedOrders: 2,
        storeOrdersByProvider: [{ id: "COMMERCE7", name: "Commerce7", orders: 2 } as never],
      }),
      true,
    );
    assert.equal(
      isAttributionUnavailable({
        totalIngestedOrders: 4,
        storeOrdersByProvider: [
          { id: "SHOPIFY", name: "Shopify", orders: 2 } as never,
          { id: "COMMERCE7", name: "Commerce7", orders: 2 } as never,
        ],
      }),
      false,
    );
  });
});

type FakeOrder = {
  id: string;
  provider: CommerceProvider;
  attributionId: string | null;
};
// One linked Shopify order, one unmatched Shopify order, two Commerce7 orders.
const ORDERS: FakeOrder[] = [
  { id: "s-linked", provider: "SHOPIFY", attributionId: "attr-1" },
  { id: "s-unmatched", provider: "SHOPIFY", attributionId: null },
  { id: "c-1", provider: "COMMERCE7", attributionId: null },
  { id: "c-2", provider: "COMMERCE7", attributionId: null },
];

/** Evaluates exactly the where-shapes buildAttributionWhere produces, like the database would. */
function matches(order: FakeOrder, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    const value = (order as Record<string, unknown>)[key];
    if (condition === null) return value === null;
    const c = condition as { not?: null; in?: unknown[] };
    if ("not" in c) return value !== c.not;
    if (c.in) return c.in.includes(value);
    return false;
  });
}

describe("attribution states across filters, rows and totals", () => {
  test("totals: four imported, one attributed, one unattributed, two unavailable", () => {
    assert.deepEqual(summarizeOrderAttribution(ORDERS.map((o) => ({ provider: o.provider, attributed: o.attributionId !== null }))), {
      total: 4,
      attributed: 1,
      unattributed: 1,
      unavailable: 2,
    });
  });

  test("each row is classified from provider and match", () => {
    assert.equal(classifyOrderAttribution({ provider: "SHOPIFY", attributed: true }), "attributed");
    assert.equal(classifyOrderAttribution({ provider: "SHOPIFY", attributed: false }), "unattributed");
    assert.equal(classifyOrderAttribution({ provider: "COMMERCE7", attributed: false }), "unavailable");
  });

  test("the filter values the server accepts", () => {
    assert.equal(normalizeAttributionFilter("unavailable"), "unavailable");
    assert.equal(normalizeAttributionFilter("bogus"), null);
  });

  test("where-clauses select exactly the right rows", () => {
    const pick = (filter: "attributed" | "unattributed" | "unavailable" | null) =>
      ORDERS.filter((o) => matches(o, buildAttributionWhere(filter) as Record<string, unknown>)).map((o) => o.id);
    assert.deepEqual(pick("attributed"), ["s-linked"]);
    assert.deepEqual(pick("unattributed"), ["s-unmatched"], "Commerce7 orders are never 'unattributed'");
    assert.deepEqual(pick("unavailable"), ["c-1", "c-2"]);
    assert.deepEqual(pick(null), ORDERS.map((o) => o.id));
  });

  test("the orders API returns one row for the unattributed filter", async () => {
    const context: BrandAdminContext = {
      userId: "u",
      selectionRequired: false,
      brands: [{ id: "b", name: "B", slug: "b", membershipRole: "ADMIN" }],
      membership: {
        id: "m",
        role: "ADMIN",
        brand: { id: "b", name: "B", slug: "b", bio: null, websiteUrl: null, logoUrl: null, coverImageUrl: null },
      },
    };
    const res = await brandCommerceOrdersGetImpl(
      {
        getContext: async () => context,
        findOrders: async (input) =>
          ORDERS.filter((o) => matches(o, input.attributionWhere as Record<string, unknown>)).map((o) => ({
            id: o.id,
            connectionId: "c",
            provider: o.provider,
            orderNumber: o.id,
            providerCreatedAt: null,
            createdAt: new Date("2026-01-01T00:00:00Z"),
            updatedAt: new Date("2026-01-01T00:00:00Z"),
            financialStatus: "PAID" as const,
            fulfillmentStatus: null,
            currencyCode: "USD",
            minorUnitExponent: 2,
            totalMinor: BigInt(100),
            totalRefundedMinor: BigInt(0),
            netRevenueMinor: BigInt(100),
            attributionId: o.attributionId,
          })),
      },
      { provider: null, financialStatus: null, attributed: "unattributed", cursor: null, limit: "20" } as never,
    );
    const body = await res.json();
    assert.deepEqual(body.data.map((r: { id: string }) => r.id), ["s-unmatched"]);
  });
});
