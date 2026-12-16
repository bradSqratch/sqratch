"use client";

import { useBrandFetch } from "@/components/brand/brand-fetch";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { BrandPageShell } from "@/components/brand/page-shell";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { PageCard } from "@/components/experience/experience-shell";
import { ConfirmDestructive } from "@/components/confirm-destructive";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

type BrandProfileResponse = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  websiteUrl: string | null;
  logoUrl: string | null;
  coverImageUrl: string | null;
  shopifyShopDomain: string | null;
  shopifyInstalledAt: string | null;
  shopifyUninstalledAt: string | null;
  shopifyConnectionStatus: "DISCONNECTED" | "CONNECTED" | "UNINSTALLED";
  shopifyLastProductSyncAt: string | null;
  /** Latest finished catalog sync; a product preview does not change it. */
  shopifyLastCompletedSyncAt?: string | null;
  /** True once the store has granted the read_orders scope. */
  orderAttributionReady: boolean;
  /** True once the store has granted the read_themes scope (scope only — not live embed state). */
  themeVerificationScopeReady: boolean;
  themeTracking: {
    provider: string;
    state: "PERMISSION_REQUIRED" | "NOT_CONFIGURED" | "DISABLED" | "ENABLED" | "UNKNOWN";
  };
  overallConversionTrackingReady: boolean;
  /** True when a connected store still needs to approve a pending Shopify scope prompt. */
  shopifyPermissionsNeedApproval: boolean;
  /**
   * Shopify Admin App Home deep link — opens Shopify's own native permission
   * approval screen when one is pending. Null means the link cannot be
   * offered yet.
   */
  shopifyPermissionApprovalUrl: string | null;
  /**
   * Theme Editor deep link that pre-selects the SQRATCH app-embed block, built
   * and validated server-side. Null means the link cannot be offered yet.
   */
  shopifyAppEmbedDeepLink: string | null;
} | null;

type ShopifyProduct = {
  id: string;
  title: string;
  handle: string;
  productUrl: string;
  imageUrl: string | null;
  images: string[];
  priceRange: {
    min: number | null;
    max: number | null;
  };
  variantIds: string[];
};

type BrandShopifyClientProps = {
  isPublicShopifyApp: boolean;
};

export function BrandShopifyClient({
  isPublicShopifyApp,
}: BrandShopifyClientProps) {
  const searchParams = useSearchParams();
  const brandFetch = useBrandFetch();
  const [brand, setBrand] = useState<BrandProfileResponse>(null);
  const [shopDomain, setShopDomain] = useState("");
  // The Products page owns the catalog. This page only offers a live reachability check.
  const [liveCheck, setLiveCheck] = useState<{ ok: true; count: number } | { ok: false; message: string } | null>(null);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const isConnected = Boolean(
    brand?.shopifyConnectionStatus === "CONNECTED" && brand?.shopifyShopDomain,
  );

  useEffect(() => {
    async function load() {
      setLoading(true);
      setError(null);
      setMessage(null);

      const oauthError = searchParams.get("error");

      if (oauthError) {
        setError(`Shopify connection failed: ${oauthError.replaceAll("_", " ")}`);
      }

      try {
        const brandData =
          await fetchJson<BrandProfileResponse>("/api/brand/shopify/status");
        setBrand(brandData);
        if (brandData?.shopifyShopDomain) {
          setShopDomain(brandData.shopifyShopDomain);
        }

        if (brandData?.shopifyConnectionStatus === "CONNECTED") {
          if (searchParams.get("connected") === "1") {
            setMessage("Shopify connected successfully.");
          }
        } else if (brandData?.shopifyConnectionStatus === "UNINSTALLED") {
          setMessage(
            "Shopify app was uninstalled from the store. Reconnect to fetch products.",
          );
        } else if (brandData?.shopifyConnectionStatus === "DISCONNECTED") {
          setMessage("Shopify disconnected.");
        }
      } catch (loadError) {
        setError(getErrorMessage(loadError, "Failed to load Shopify status."));
      } finally {
        setLoading(false);
      }
    }

    void load();
  }, [searchParams]);

  async function checkLiveConnection() {
    setSyncing(true);
    setLiveCheck(null);

    try {
      const productData = await fetchJson<ShopifyProduct[]>(
        "/api/brand/shopify/products",
      );
      setLiveCheck({ ok: true, count: productData.length });
    } catch (syncError) {
      setLiveCheck({
        ok: false,
        message: getErrorMessage(syncError, "Couldn't reach Shopify. Try again."),
      });
    } finally {
      setSyncing(false);
    }
  }

  async function disconnectShopify() {
    setDisconnecting(true);
    setError(null);
    setMessage(null);

    try {
      const updated = await brandFetch<{
        shopifyShopDomain: string | null;
        shopifyInstalledAt: string | null;
        shopifyUninstalledAt: string | null;
        shopifyConnectionStatus: "DISCONNECTED" | "CONNECTED" | "UNINSTALLED";
        shopifyLastProductSyncAt: string | null;
      }>("/api/brand/shopify/disconnect", {
        method: "POST",
      });

      setBrand((current) =>
        current
          ? {
              ...current,
              ...updated,
            }
          : current,
      );
      setLiveCheck(null);
      setMessage("Shopify disconnected.");
    } catch (disconnectError) {
      setError(
        getErrorMessage(disconnectError, "Failed to disconnect Shopify."),
      );
    } finally {
      setDisconnecting(false);
    }
  }

  // ---------------------------------------------------------------------------
  // Bounded status polling after "Approve Shopify permissions" — Shopify's
  // native approval screen opens in a NEW tab, so this tab has no other way
  // to learn when the merchant finishes. Polls every 4s for at most ~2
  // minutes; stops early once permissions read ready, on unmount, or at the
  // timeout. "Refresh status" (below) remains the always-available manual
  // fallback — polling never replaces it, only supplements it.
  // ---------------------------------------------------------------------------
  const POLL_INTERVAL_MS = 4000;
  const POLL_TIMEOUT_MS = 120_000;
  const [isPollingApproval, setIsPollingApproval] = useState(false);
  const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopApprovalPolling = useCallback(() => {
    if (pollIntervalRef.current !== null) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
    if (pollTimeoutRef.current !== null) {
      clearTimeout(pollTimeoutRef.current);
      pollTimeoutRef.current = null;
    }
    setIsPollingApproval(false);
  }, []);

  // Always clear any pending timers on unmount — never let a poll interval
  // outlive the component (e.g. after navigating away from this page).
  useEffect(() => {
    return () => {
      if (pollIntervalRef.current !== null) clearInterval(pollIntervalRef.current);
      if (pollTimeoutRef.current !== null) clearTimeout(pollTimeoutRef.current);
    };
  }, []);

  const startApprovalPolling = useCallback(() => {
    stopApprovalPolling();
    setIsPollingApproval(true);

    pollIntervalRef.current = setInterval(() => {
      void (async () => {
        try {
          const brandData =
            await fetchJson<BrandProfileResponse>("/api/brand/shopify/status");
          setBrand(brandData);
          if (brandData && !brandData.shopifyPermissionsNeedApproval) {
            stopApprovalPolling();
          }
        } catch {
          // A transient failure during a background poll should not surface
          // as a page error — "Refresh status" remains available, and the
          // next tick simply tries again.
        }
      })();
    }, POLL_INTERVAL_MS);

    pollTimeoutRef.current = setTimeout(() => {
      stopApprovalPolling();
    }, POLL_TIMEOUT_MS);
  }, [stopApprovalPolling]);

  function themeTrackingLabel(state: NonNullable<BrandProfileResponse>["themeTracking"]["state"] | undefined) {
    switch (state) {
      case "ENABLED": return "Enabled";
      case "DISABLED": return "Disabled";
      case "NOT_CONFIGURED": return "Not configured";
      case "PERMISSION_REQUIRED": return "Needs approval";
      default: return "Unknown";
    }
  }

  return (
    <BrandPageShell
      title="Shopify Connect"
      description="Connect the brand Shopify store, view the current connection status, and sync products into the dashboard."
      actions={
        <Link
          href="/dashboard/brand/commerce"
          className="inline-flex h-9 items-center rounded-lg border border-edge/15 bg-inset/20 px-3 text-sm text-ink hover:bg-glass-10 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          Back to Store
        </Link>
      }
    >
      <PageCard>
        {loading ? (
          <p className="text-sm text-copy-65">Loading Shopify status...</p>
        ) : (
          <div className="space-y-5">
            <div className="grid gap-4 lg:grid-cols-3">
              <div className="rounded-2xl border border-edge/10 bg-inset/20 p-4">
                <p className="text-sm text-copy-55">Status</p>
                <p className="mt-2 text-2xl font-semibold">
                  {brand?.shopifyConnectionStatus === "CONNECTED"
                    ? "Connected"
                    : brand?.shopifyConnectionStatus === "UNINSTALLED"
                      ? "Uninstalled"
                      : "Not connected"}
                </p>
              </div>
              <div className="rounded-2xl border border-edge/10 bg-inset/20 p-4">
                <p className="text-sm text-copy-55">Shop domain</p>
                <p className="mt-2 text-sm text-copy-80">
                  {brand?.shopifyShopDomain || "Not set"}
                </p>
              </div>
              <div className="rounded-2xl border border-edge/10 bg-inset/20 p-4">
                <p className="text-sm text-copy-55">Last completed catalog sync</p>
                <p className="mt-2 text-sm text-copy-80">
                  {brand?.shopifyLastCompletedSyncAt
                    ? new Date(brand.shopifyLastCompletedSyncAt).toLocaleString()
                    : "Never"}
                </p>
              </div>
            </div>

            {isPublicShopifyApp ? (
              <div className="rounded-2xl border border-[#b7a6e8]/20 bg-[#b7a6e8]/10 p-4 text-sm leading-6 text-copy-75">
                To connect Shopify, install or open SQRATCH from your Shopify
                Admin. The store connection is completed from the embedded
                SQRATCH app.
              </div>
            ) : (
              <div className="space-y-2">
                <label className="text-sm text-copy-70">Shopify domain</label>
                <Input
                  value={shopDomain}
                  onChange={(event) => setShopDomain(event.target.value)}
                  placeholder="your-store.myshopify.com"
                  className="border-edge/10 bg-inset/20 text-ink"
                />
              </div>
            )}

            <div className="flex flex-wrap gap-3">
              {!isPublicShopifyApp ? (
                <Button
                  type="button"
                  onClick={() => {
                    window.location.href = `/api/shopify/oauth/start?shop=${encodeURIComponent(
                      shopDomain,
                    )}`;
                  }}
                  disabled={!shopDomain.trim() || isConnected}
                  className="rounded-full border border-edge bg-primary text-primary-foreground"
                >
                  {isConnected ? "Shopify Connected" : "Connect Shopify"}
                </Button>
              ) : null}

              <Button
                asChild
                type="button"
                variant="outline"
                className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
              >
                <Link href="/dashboard/brand/products">View products</Link>
              </Button>

              {isConnected ? (
                <ConfirmDestructive
                  title="Disconnect Shopify?"
                  description="SQRATCH stops syncing products and receiving orders from this store, and the Shopify rewards stop working until you reinstall the app and reconnect. Existing products, orders, and analytics are kept."
                  confirmLabel="Disconnect Shopify"
                  onConfirm={disconnectShopify}
                  trigger={
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={disconnecting}
                      className="rounded-full border border-red-500/40 bg-red-500 text-white hover:bg-red-500/90"
                    >
                      {disconnecting ? "Disconnecting..." : "Disconnect Shopify"}
                    </Button>
                  }
                />
              ) : null}
            </div>

            {error && <p className="text-sm text-red-700 dark:text-red-300">{error}</p>}
            {message && <p className="text-sm text-emerald-700 dark:text-emerald-300">{message}</p>}
          </div>
        )}
      </PageCard>

      {isConnected && (
        <PageCard>
          <h2 className="text-xl font-semibold">Conversion tracking</h2>
          <p className="mt-2 text-sm text-copy-55">
            Creator-driven orders are attributed once every step below is in
            place. The final step is enabled inside the Shopify Theme Editor.
          </p>

          {brand?.shopifyPermissionsNeedApproval && (
            <div className="mt-5 rounded-2xl border border-amber-400/30 bg-amber-400/10 p-4">
              <h3 className="text-sm font-semibold text-amber-700 dark:text-amber-200">
                Shopify permissions need updating
              </h3>
              <p className="mt-2 text-sm leading-6 text-copy-75">
                {[
                  !brand.orderAttributionReady ? "Order conversion access" : null,
                  !brand.themeVerificationScopeReady ? "Theme verification access" : null,
                ]
                  .filter(Boolean)
                  .join(" and ")}
                {" "}
                {!brand.orderAttributionReady && !brand.themeVerificationScopeReady ? "are" : "is"}{" "}
                waiting on your approval in Shopify. This does not affect your
                existing product catalog or reward redemptions.
              </p>
              {brand.shopifyPermissionApprovalUrl ? (
                <div className="mt-3 space-y-2">
                  <Button
                    asChild
                    className="rounded-full border border-edge bg-primary text-primary-foreground"
                  >
                    <a
                      href={brand.shopifyPermissionApprovalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => startApprovalPolling()}
                    >
                      Approve Shopify permissions
                    </a>
                  </Button>
                  <p className="text-xs text-copy-55">
                    This opens SQRATCH in Shopify Admin, where Shopify shows its
                    own permission screen. Review it there and press{" "}
                    <span className="font-medium text-copy-75">Update</span>.
                    {isPollingApproval
                      ? " Checking for approval automatically..."
                      : null}
                  </p>
                </div>
              ) : (
                <p className="mt-3 text-xs text-copy-55">
                  The approval link becomes available once the store
                  connection finishes installing.
                </p>
              )}
            </div>
          )}

          <details
            open={!brand?.overallConversionTrackingReady}
            className="mt-5 overflow-hidden rounded-2xl border border-edge/10 bg-inset/20"
          >
            <summary className="flex cursor-pointer items-center justify-between gap-2 px-4 py-3 text-sm font-medium text-ink focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
              <span>Setup steps</span>
              <span
                className={`text-sm font-normal ${
                  brand?.overallConversionTrackingReady
                    ? "text-emerald-700 dark:text-emerald-300"
                    : "text-amber-700 dark:text-amber-300"
                }`}
              >
                {brand?.overallConversionTrackingReady ? "Complete" : "Needs attention"}
              </span>
            </summary>
          <div className="divide-y divide-edge/10 border-t border-edge/10">
            {[
              {
                label: "Shopify connection",
                value:
                  brand?.shopifyConnectionStatus === "CONNECTED"
                    ? "Connected"
                    : brand?.shopifyConnectionStatus === "UNINSTALLED"
                      ? "Uninstalled"
                      : "Not connected",
                ready: brand?.shopifyConnectionStatus === "CONNECTED",
              },
              {
                label: "Product catalog",
                value: brand?.shopifyLastCompletedSyncAt
                  ? "Ready"
                  : "Not yet synced",
                ready: Boolean(brand?.shopifyLastCompletedSyncAt),
              },
              {
                label: "Order access",
                value: brand?.orderAttributionReady ? "Ready" : "Needs approval",
                ready: Boolean(brand?.orderAttributionReady),
              },
              {
                label: "Theme verification access",
                value: brand?.themeVerificationScopeReady ? "Ready" : "Needs approval",
                ready: Boolean(brand?.themeVerificationScopeReady),
              },
              {
                label: "Storefront conversion tracking",
                value: themeTrackingLabel(brand?.themeTracking?.state),
                ready: brand?.themeTracking?.state === "ENABLED",
              },
              {
                label: "Overall conversion tracking",
                value: brand?.overallConversionTrackingReady ? "Ready" : "Not ready",
                ready: Boolean(brand?.overallConversionTrackingReady),
              },
            ].map((row) => (
              <div
                key={row.label}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
              >
                <p className="text-sm text-copy-55">{row.label}</p>
                <p
                  className={`text-sm ${
                    row.ready ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"
                  }`}
                >
                  {row.value}
                </p>
              </div>
            ))}
          </div>
          </details>

          <Button
            type="button"
            variant="outline"
            onClick={() => window.location.reload()}
            className="mt-4 rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
          >
            Refresh status
          </Button>

          {brand?.shopifyAppEmbedDeepLink ? (
            <div className="mt-5 space-y-3">
              <Button
                asChild
                className="rounded-full border border-edge bg-primary text-primary-foreground"
              >
                <a
                  href={brand.shopifyAppEmbedDeepLink}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Enable conversion tracking
                </a>
              </Button>
              <p className="text-sm text-copy-55">
                This opens Shopify&apos;s Theme Editor with the SQRATCH block
                ready to enable. Press Save in the editor to activate it.
              </p>
            </div>
          ) : (
            <p className="mt-5 text-sm text-copy-55">
              The Theme Editor link becomes available once the store connection
              finishes installing.
            </p>
          )}
        </PageCard>
      )}

      {isConnected ? (
        <Collapsible
          open={diagnosticsOpen}
          onOpenChange={setDiagnosticsOpen}
          className="rounded-lg border border-edge/10 bg-inset/10"
        >
          <CollapsibleTrigger className="flex w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm">
            <span>
              <span className="font-medium">Diagnostics</span>
              <span className="text-copy-65"> &middot; check the live connection</span>
            </span>
            <span className="text-xs text-copy-65">{diagnosticsOpen ? "Hide" : "Show"}</span>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="space-y-3 border-t border-edge/10 px-4 py-3">
              <p className="text-sm text-copy-65">
                Asks Shopify directly whether it responds. It doesn&apos;t change your catalog; manage
                products on the Products page.
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => void checkLiveConnection()}
                disabled={syncing}
                className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
              >
                {syncing ? "Checking..." : "Check live connection"}
              </Button>
              {liveCheck?.ok ? (
                <p role="status" className="text-sm text-emerald-700 dark:text-emerald-300">
                  Shopify responded. {liveCheck.count} active product{liveCheck.count === 1 ? "" : "s"} visible.
                </p>
              ) : null}
              {liveCheck && !liveCheck.ok ? (
                <p role="alert" className="text-sm text-amber-700 dark:text-amber-200">
                  {liveCheck.message}
                </p>
              ) : null}
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </BrandPageShell>
  );
}
