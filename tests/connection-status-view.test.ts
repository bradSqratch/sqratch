import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  describeConnectionStatus,
  describeProviderFailureAfterRefresh,
  describeProviderOperationFailure,
  formatShortDate,
  type StatusConnectionState,
} from "@/lib/commerce/connection-status-view";

const now = new Date("2026-12-11T12:00:00Z");

describe("describeConnectionStatus", () => {
  test("a status that cannot load is 'Status unavailable' with Retry and never reconnect", () => {
    const view = describeConnectionStatus({ load: "error", provider: "SHOPIFY", status: "CONNECTED" });
    assert.equal(view.headline, "Status unavailable");
    assert.equal(view.action?.kind, "retry");
  });

  test("loading offers no action", () => {
    const view = describeConnectionStatus({ load: "loading", provider: null, status: null });
    assert.equal(view.action, null);
  });

  test("only REQUIRES_RECONNECT and ERROR ever offer a reconnect action", () => {
    const states: StatusConnectionState[] = ["PENDING", "CONNECTED", "REQUIRES_RECONNECT", "DISCONNECTED", "UNINSTALLED", "ERROR"];
    for (const status of states) {
      for (const lastCompletedSyncAt of [null, "2026-08-01T00:00:00Z", "2026-12-10T00:00:00Z"]) {
        const view = describeConnectionStatus({ load: "ok", provider: "COMMERCE7", status, lastCompletedSyncAt, now });
        const offersReconnect = view.action?.kind === "reconnect";
        assert.equal(offersReconnect, status === "REQUIRES_RECONNECT" || status === "ERROR", `${status}/${lastCompletedSyncAt}`);
        if (status === "CONNECTED") {
          assert.ok(!/reconnect/i.test(`${view.headline} ${view.detail ?? ""}`), "a connected store never says reconnect");
        }
      }
    }
  });

  test("reconnect wording names the provider and points at its own recovery page", () => {
    const shopify = describeConnectionStatus({ load: "ok", provider: "SHOPIFY", status: "REQUIRES_RECONNECT" });
    assert.equal(shopify.headline, "Reconnect Shopify to resume updates");
    assert.equal(shopify.action?.kind === "reconnect" && shopify.action.href, "/dashboard/brand/shopify");
    const c7 = describeConnectionStatus({ load: "ok", provider: "COMMERCE7", status: "REQUIRES_RECONNECT" });
    assert.equal(c7.action?.kind === "reconnect" && c7.action.href, "/dashboard/brand/commerce");
  });

  test("a connected store with an old catalog stays healthy and reports the date", () => {
    const view = describeConnectionStatus({
      load: "ok",
      provider: "COMMERCE7",
      status: "CONNECTED",
      lastCompletedSyncAt: "2026-10-08T15:00:00Z",
      syncHistory: "available",
      now,
    });
    assert.equal(view.tone, "ok");
    assert.equal(view.headline, "Commerce7 connected");
    assert.equal(view.detail, "Products last updated Oct 8.");
  });

  test("unavailable history is not described as a failed or missing sync", () => {
    const view = describeConnectionStatus({ load: "ok", provider: "SHOPIFY", status: "CONNECTED", syncHistory: "unavailable", now });
    assert.equal(view.detail, "Update history is unavailable right now.");
    assert.equal(view.action, null);
  });

  test("a failed, partial or stale last attempt is a warning with a sync action, not a reconnect", () => {
    for (const lastAttempt of [{ status: "FAILED" }, { status: "PARTIAL" }, { status: "RUNNING", stale: true }]) {
      const view = describeConnectionStatus({ load: "ok", provider: "SHOPIFY", status: "CONNECTED", lastAttempt, lastCompletedSyncAt: "2026-12-01T00:00:00Z", now });
      assert.equal(view.kind, "connected_attention");
      assert.equal(view.action?.kind, "sync");
    }
  });

  test("a run in progress is reported as such, never as 'not synced yet'", () => {
    const view = describeConnectionStatus({
      load: "ok", provider: "SHOPIFY", status: "CONNECTED", syncHistory: "available",
      lastAttempt: { status: "RUNNING" }, lastCompletedSyncAt: "2026-10-08T00:00:00Z", now,
    });
    assert.match(view.detail ?? "", /in progress/);
    assert.match(view.detail ?? "", /Oct 8/);
    assert.equal(view.action, null);
  });

  test("a never-synced connected store suggests the first sync", () => {
    const view = describeConnectionStatus({ load: "ok", provider: "SHOPIFY", status: "CONNECTED", syncHistory: "available", now });
    assert.equal(view.detail, "Products haven't been synced yet.");
    assert.equal(view.action?.kind, "sync");
  });
});

describe("describeProviderOperationFailure", () => {
  test("a transient failure says try again and never suggests reconnect", () => {
    for (const input of [
      { httpStatus: 503, code: "TEMPORARILY_UNAVAILABLE" },
      { httpStatus: 500 },
      { httpStatus: null },
    ]) {
      const view = describeProviderOperationFailure({ provider: "SHOPIFY", storedStatus: "CONNECTED", ...input });
      assert.equal(view.reconnect, null);
      assert.equal(view.retry, true);
      assert.match(view.message, /temporarily unavailable/i);
    }
  });

  test("reconnect is suggested only when the stored status requires it", () => {
    const view = describeProviderOperationFailure({ provider: "SHOPIFY", httpStatus: 401, storedStatus: "REQUIRES_RECONNECT" });
    assert.equal(view.reconnect?.href, "/dashboard/brand/shopify");
    assert.equal(view.retry, false);
  });
});

describe("formatShortDate", () => {
  test("uses a short UTC month and day, adding the year only when it differs", () => {
    assert.equal(formatShortDate("2026-10-08T23:59:00Z", now), "Oct 8");
    assert.equal(formatShortDate("2025-10-08T00:00:00Z", now), "Oct 8, 2025");
    assert.equal(formatShortDate("nope", now), null);
  });
});

describe("describeProviderFailureAfterRefresh (05b)", () => {
  const base = { provider: "SHOPIFY" as const, httpStatus: 401, code: null };

  test("the page loaded CONNECTED, the product request is rejected, and the refreshed status needs a reconnect: Reconnect, no Retry", async () => {
    let refreshed = 0;
    const view = await describeProviderFailureAfterRefresh({
      ...base,
      refresh: async () => {
        refreshed += 1;
        return "REQUIRES_RECONNECT";
      },
    });
    assert.equal(refreshed, 1, "the shared status is re-read");
    assert.equal(view.retry, false);
    assert.equal(view.reconnect?.label, "Reconnect Shopify");
  });

  test("a temporary 503 with a still-connected refresh offers Retry and no Reconnect", async () => {
    const view = await describeProviderFailureAfterRefresh({
      ...base,
      httpStatus: 503,
      refresh: async () => "CONNECTED",
    });
    assert.equal(view.retry, true);
    assert.equal(view.reconnect, null);
    assert.match(view.message, /temporarily unavailable/);
  });

  test("if the refresh itself fails the status is unknown: Retry, never Reconnect", async () => {
    const view = await describeProviderFailureAfterRefresh({
      ...base,
      refresh: async () => {
        throw new Error("network");
      },
    });
    assert.equal(view.retry, true);
    assert.equal(view.reconnect, null);
  });

  test("a refresh that returns nothing is treated the same as unknown", async () => {
    const view = await describeProviderFailureAfterRefresh({ ...base, refresh: async () => null });
    assert.equal(view.retry, true);
    assert.equal(view.reconnect, null);
  });

  test("an ERROR connection after the failure also asks to reconnect", async () => {
    const view = await describeProviderFailureAfterRefresh({ ...base, refresh: async () => "ERROR" });
    assert.ok(view.reconnect);
  });
});
