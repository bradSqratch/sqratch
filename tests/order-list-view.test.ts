import "./env-setup";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { brandCommerceOrdersGetImpl } from "../src/app/api/brand/commerce/orders/route";
import {
  describeOrderRowDates,
  listActiveSecondaryFilters,
  sanitizeOrderListReturnQuery,
  summarizeActiveFilters,
} from "../src/lib/commerce/order-list-view";
import type { BrandAdminContext } from "../src/lib/brand-auth";

const context: BrandAdminContext = {
  userId: "u",
  selectionRequired: false,
  brands: [{ id: "brand-a", name: "A", slug: "a", membershipRole: "ADMIN" }],
  membership: {
    id: "m",
    role: "ADMIN",
    brand: { id: "brand-a", name: "A", slug: "a", bio: null, websiteUrl: null, logoUrl: null, coverImageUrl: null },
  },
};

const MONDAY = "2026-08-03T10:00:00.000Z";
const FRIDAY = "2026-08-07T15:30:00.000Z";

function row(over: Record<string, unknown> = {}) {
  return {
    id: "o1",
    connectionId: "conn-1",
    provider: "SHOPIFY" as const,
    orderNumber: "1001",
    providerCreatedAt: new Date(MONDAY),
    createdAt: new Date(FRIDAY),
    updatedAt: new Date(FRIDAY),
    financialStatus: "PAID" as const,
    fulfillmentStatus: null,
    currencyCode: "USD",
    minorUnitExponent: 2,
    totalMinor: BigInt(100),
    totalRefundedMinor: BigInt(0),
    netRevenueMinor: BigInt(100),
    attributionId: null,
    ...over,
  };
}

describe("receipt date vs order date", () => {
  test("the API returns both timestamps", async () => {
    const res = await brandCommerceOrdersGetImpl({ getContext: async () => context, findOrders: async () => [row()] });
    const [order] = (await res.json()).data;
    assert.equal(order.storeOrderDate, MONDAY);
    assert.equal(order.receivedAt, FRIDAY);
    assert.equal(order.orderDate, MONDAY, "default display date stays the store date");
  });
  test("an order the provider never dated has no store date and shows the receipt time", async () => {
    const res = await brandCommerceOrdersGetImpl({
      getContext: async () => context,
      findOrders: async () => [row({ providerCreatedAt: null })],
    });
    const [order] = (await res.json()).data;
    assert.equal(order.storeOrderDate, null);
    assert.equal(order.orderDate, FRIDAY);
  });
  test("a Monday order imported on Friday shows Friday when sorted by receipt, Monday stays available", () => {
    const dates = describeOrderRowDates({ orderDate: MONDAY, storeOrderDate: MONDAY, receivedAt: FRIDAY }, "received");
    assert.deepEqual(dates.primary, { label: "Received", value: FRIDAY });
    assert.deepEqual(dates.secondary, { label: "Order date", value: MONDAY });
  });
  test("sorted by store date, the order date is shown", () => {
    const dates = describeOrderRowDates({ orderDate: MONDAY, storeOrderDate: MONDAY, receivedAt: FRIDAY }, "");
    assert.deepEqual(dates.primary, { label: "Order date", value: MONDAY });
    assert.equal(dates.secondary, null);
  });
  test("an older server without receipt time falls back to the order date, never a blank", () => {
    const dates = describeOrderRowDates({ orderDate: MONDAY }, "received");
    assert.deepEqual(dates.primary, { label: "Order date", value: MONDAY });
  });
});

describe("store filter validation", () => {
  test("a store that is not this brand's answers STORE_NOT_FOUND and never lists orders", async () => {
    let listed = false;
    const res = await brandCommerceOrdersGetImpl(
      {
        getContext: async () => context,
        connectionBelongsToBrand: async () => false,
        findOrders: async () => {
          listed = true;
          return [];
        },
      },
      { connectionId: "someone-elses-store" },
    );
    assert.equal(res.status, 404);
    assert.equal((await res.json()).code, "STORE_NOT_FOUND");
    assert.equal(listed, false);
  });
  test("the brand is part of the membership check, so a valid id from another brand is rejected", async () => {
    const seen: Array<{ brandId: string; connectionId: string }> = [];
    await brandCommerceOrdersGetImpl(
      {
        getContext: async () => context,
        connectionBelongsToBrand: async (input) => {
          seen.push(input);
          return false;
        },
        findOrders: async () => [],
      },
      { connectionId: "conn-9" },
    );
    assert.deepEqual(seen, [{ brandId: "brand-a", connectionId: "conn-9" }]);
  });
  test("an owned store lists its orders, and no store skips the check", async () => {
    let checks = 0;
    const deps = {
      getContext: async () => context,
      connectionBelongsToBrand: async () => {
        checks += 1;
        return true;
      },
      findOrders: async () => [row()],
    };
    assert.equal((await brandCommerceOrdersGetImpl(deps, { connectionId: "conn-1" })).status, 200);
    assert.equal(checks, 1);
    assert.equal((await brandCommerceOrdersGetImpl(deps, {})).status, 200);
    assert.equal(checks, 1, "no store filter, no lookup");
  });
});

describe("list filters carried to the detail page and back", () => {
  test("keeps the store, statuses, dates, basis and sort", () => {
    const query = sanitizeOrderListReturnQuery(
      "connectionId=conn-1&financialStatus=PAID&fulfillmentStatus=FULFILLED&attributed=unavailable&dateFrom=2026-08-01T00:00:00.000Z&dateTo=2026-08-31T00:00:00.000Z&dateBasis=ingested&sort=received",
    );
    const params = new URLSearchParams(query);
    assert.equal(params.get("connectionId"), "conn-1");
    assert.equal(params.get("financialStatus"), "PAID");
    assert.equal(params.get("attributed"), "unavailable");
    assert.equal(params.get("dateBasis"), "ingested");
    assert.equal(params.get("sort"), "received");
    assert.equal(params.get("dateFrom"), "2026-08-01T00:00:00.000Z");
  });
  test("never carries the order number or a cursor", () => {
    const query = sanitizeOrderListReturnQuery("orderNumber=1002&cursor=abc&connectionId=conn-1");
    assert.equal(query, "connectionId=conn-1");
  });
  test("drops hand-edited values instead of echoing them", () => {
    assert.equal(
      sanitizeOrderListReturnQuery("connectionId=%3Cscript%3E&financialStatus=DROP&attributed=maybe&sort=oldest&dateFrom=garbage&x=1"),
      "",
    );
  });
  test("accepts a leading question mark and nothing at all", () => {
    assert.equal(sanitizeOrderListReturnQuery("?connectionId=c_1"), "connectionId=c_1");
    assert.equal(sanitizeOrderListReturnQuery(""), "");
  });
});

describe("summarizeActiveFilters", () => {
  test("says only 'More filters' when no secondary filter is set", () => {
    assert.equal(summarizeActiveFilters({}), "More filters");
    assert.equal(
      summarizeActiveFilters({ orderNumber: "  ", financialStatus: "", fulfillmentStatus: "", attributed: "", sort: "" }),
      "More filters",
    );
  });

  test("lists the active filters as short text", () => {
    assert.equal(
      summarizeActiveFilters({ attributed: "unavailable", financialStatus: "PAID" }),
      "More filters · Attribution: Unavailable, Status: Paid",
    );
    assert.deepEqual(
      listActiveSecondaryFilters({
        attributed: "attributed",
        financialStatus: "PARTIALLY_PAID",
        fulfillmentStatus: "UNFULFILLED",
        orderNumber: " 1002 ",
        sort: "received",
      }),
      [
        "Attribution: Attributed",
        "Status: Partially paid",
        "Fulfillment: Unfulfilled",
        "Order: 1002",
        "Sort: Received by SQRATCH",
      ],
    );
  });

  test("an unknown value is shown as given rather than hidden", () => {
    assert.equal(summarizeActiveFilters({ financialStatus: "WEIRD" }), "More filters · Status: WEIRD");
  });
});
