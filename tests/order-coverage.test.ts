import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { describeOrderCoverage } from "@/lib/commerce/order-coverage";

const now = new Date("2026-12-11T12:00:00Z");
const base = {
  provider: "SHOPIFY" as const,
  status: "CONNECTED" as const,
  latestOrderIngestedAt: "2026-08-26T10:00:00Z",
  latestWebhookProcessedAt: "2026-08-26T10:01:00Z",
  now,
};

describe("describeOrderCoverage", () => {
  test("a healthy connection reports the last order and webhook without claiming completeness", () => {
    const view = describeOrderCoverage(base);
    assert.equal(view.tone, "ok");
    assert.equal(view.text, "Shopify: Last order received Aug 26 · last webhook Aug 26");
    assert.ok(!/complete|through/i.test(view.text));
  });

  test("no orders yet is neutral wording, not a failure", () => {
    const view = describeOrderCoverage({ ...base, latestOrderIngestedAt: null, latestWebhookProcessedAt: null });
    assert.equal(view.text, "Shopify: No orders received yet");
    assert.equal(view.tone, "ok");
  });

  test("a connection that cannot receive orders is a warning that says why", () => {
    assert.match(describeOrderCoverage({ ...base, status: "REQUIRES_RECONNECT" }).text, /reconnect/i);
    assert.match(describeOrderCoverage({ ...base, status: "UNINSTALLED" }).text, /no new orders/i);
    for (const status of ["REQUIRES_RECONNECT", "DISCONNECTED", "UNINSTALLED", "ERROR", "PENDING"] as const) {
      assert.equal(describeOrderCoverage({ ...base, status }).tone, "warning", status);
    }
  });

  test("Commerce7 without a receiver warns; with one it reads like any healthy connection", () => {
    const off = describeOrderCoverage({ ...base, provider: "COMMERCE7", orderReceiverConfigured: false });
    assert.equal(off.tone, "warning");
    assert.match(off.text, /receiver/);
    assert.equal(describeOrderCoverage({ ...base, provider: "COMMERCE7", orderReceiverConfigured: true }).tone, "ok");
  });

  test("incomplete connection data is flagged", () => {
    const view = describeOrderCoverage({ ...base, complete: false });
    assert.equal(view.tone, "warning");
    assert.match(view.text, /couldn't load/);
  });
});
