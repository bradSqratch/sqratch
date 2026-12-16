"use client";

import { useDiscardGuard } from "@/hooks/use-discard-guard";
import { useBrandFetch } from "@/components/brand/brand-fetch";

import Image from "next/image";
import { Commerce7BrandRewardsPanel } from "@/components/rewards/commerce7-brand-rewards";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ChevronDown, Gift, Package, Pencil, Power, RefreshCw, X } from "lucide-react";
import { BrandPageShell } from "@/components/brand/page-shell";
import { RequestError, fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import {
  describeConnectionStatus,
  describeProviderFailureAfterRefresh,
  PROVIDER_LABELS,
  type OperationFailureView,
  type StatusConnectionState,
} from "@/lib/commerce/connection-status-view";
import {
  formatRewardMoney,
  formatRewardPercentage,
} from "@/lib/reward-formatting";
import { snapshotOf, useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { ConfirmDestructive } from "@/components/confirm-destructive";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type ShopifyStatus = {
  id: string;
  name: string;
  slug: string;
  shopifyShopDomain: string | null;
  shopifyConnectionStatus: StatusConnectionState;
  hasShopifyAccessToken: boolean;
  shopifyLastProductSyncAt: string | null;
  shopifyCurrencyCode: string | null;
} | null;

type ShopifyProduct = {
  id: string;
  shopifyProductGid: string;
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

type RewardProduct = {
  id?: string;
  shopifyProductGid: string;
  title: string | null;
  imageUrl: string | null;
  productUrl: string | null;
};

type ShopifyRewardCompatibilityReason =
  | "SHOPIFY_DISCONNECTED"
  | "CURRENCY_REVIEW_REQUIRED"
  | "PRODUCT_RESELECTION_REQUIRED"
  | "UNKNOWN_SOURCE_STORE";

type ComputedCompatibility = {
  compatible: boolean;
  reasons: ShopifyRewardCompatibilityReason[];
  currentShopDomain: string | null;
  currentStoreCurrency: string | null;
  sourceShopDomain: string | null;
};

type RewardOffer = {
  id: string;
  title: string;
  description: string | null;
  isActive: boolean;
  pointsCost: number;
  discountType: "FIXED_AMOUNT" | "PERCENTAGE";
  discountAmountCents: number | null;
  discountPercentageBasisPoints: number | null;
  currencyCode: string;
  claimStartsAt: string | null;
  claimEndsAt: string | null;
  codeValidDays: number;
  appliesTo: "ALL_PRODUCTS" | "SPECIFIC_PRODUCTS";
  minimumSubtotalCents: number | null;
  codePrefix: string | null;
  maxTotalRedemptions: number | null;
  maxRedemptionsPerUser: number | null;
  sourceShopDomain: string | null;
  redemptionCount: number;
  computedAvailability: {
    status:
      | "CLAIMABLE"
      | "INACTIVE"
      | "NOT_STARTED"
      | "CLAIM_WINDOW_ENDED"
      | "LIMIT_REACHED"
      | "USER_LIMIT_REACHED"
      | "SHOPIFY_DISCONNECTED";
    label: string;
    claimable: boolean;
  };
  computedCompatibility: ComputedCompatibility;
  stats: {
    totalIssued: number;
    usedCount: number;
    expiredCount: number;
    failedCount: number;
  };
  products: RewardProduct[];
};

type OfferFormState = {
  title: string;
  description: string;
  isActive: boolean;
  pointsCost: string;
  discountType: "FIXED_AMOUNT" | "PERCENTAGE";
  discountAmount: string;
  discountPercentage: string;
  currencyCode: string;
  claimStartsAt: string;
  claimEndsAt: string;
  codeValidDays: string;
  appliesTo: "ALL_PRODUCTS" | "SPECIFIC_PRODUCTS";
  minimumSubtotal: string;
  codePrefix: string;
  maxTotalRedemptions: string;
  maxRedemptionsPerUser: string;
  selectedProductGids: string[];
  currencyReviewAcknowledged: boolean;
};

const defaultForm: OfferFormState = {
  title: "",
  description: "",
  isActive: false,
  pointsCost: "",
  discountType: "FIXED_AMOUNT",
  discountAmount: "",
  discountPercentage: "",
  currencyCode: "CAD",
  claimStartsAt: "",
  claimEndsAt: "",
  codeValidDays: "30",
  appliesTo: "ALL_PRODUCTS",
  minimumSubtotal: "",
  codePrefix: "",
  maxTotalRedemptions: "",
  maxRedemptionsPerUser: "",
  selectedProductGids: [],
  currencyReviewAcknowledged: false,
};

function centsToDollars(cents: number | null) {
  if (!cents) return "";
  return (cents / 100).toFixed(2);
}

function dollarsToCents(value: string) {
  return Math.round(Number(value || 0) * 100);
}

function toInputDateTime(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}



function formatDate(value: string | null) {
  if (!value) return "Not set";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(value));
}

function getAvailabilityBadgeClass(status: RewardOffer["computedAvailability"]["status"]) {
  if (status === "CLAIMABLE") {
    return "border-emerald-300/30 bg-emerald-300/10 text-emerald-700 dark:text-emerald-100";
  }

  if (status === "SHOPIFY_DISCONNECTED" || status === "LIMIT_REACHED") {
    return "border-amber-300/25 bg-amber-300/10 text-amber-700 dark:text-amber-100";
  }

  return "border-edge/10 bg-glass-5 text-copy-60";
}

const compatibilityBadgeClasses = {
  danger: "border-red-300/25 bg-red-300/10 text-red-700 dark:text-red-200",
  warn: "border-amber-300/25 bg-amber-300/10 text-amber-700 dark:text-amber-100",
  ok: "border-emerald-300/30 bg-emerald-300/10 text-emerald-700 dark:text-emerald-100",
  muted: "border-edge/10 bg-glass-5 text-copy-50",
};

function getCompatibilityBadges(
  compatibility: ComputedCompatibility,
  isActive: boolean,
): Array<{ label: string; className: string }> {
  const badges: Array<{ label: string; className: string }> = [];

  if (compatibility.reasons.includes("SHOPIFY_DISCONNECTED")) {
    badges.push({ label: "Shopify disconnected", className: compatibilityBadgeClasses.danger });
  }
  if (compatibility.reasons.includes("CURRENCY_REVIEW_REQUIRED")) {
    badges.push({ label: "Needs currency review", className: compatibilityBadgeClasses.warn });
  }
  if (compatibility.reasons.includes("UNKNOWN_SOURCE_STORE")) {
    badges.push({ label: "Unknown previous store", className: compatibilityBadgeClasses.warn });
  }
  if (compatibility.reasons.includes("PRODUCT_RESELECTION_REQUIRED")) {
    badges.push({ label: "Product reselection required", className: compatibilityBadgeClasses.warn });
  }
  if (compatibility.compatible && !isActive) {
    badges.push({ label: "Compatible but inactive", className: compatibilityBadgeClasses.muted });
  }
  if (compatibility.compatible && isActive) {
    badges.push({ label: "Active and claimable", className: compatibilityBadgeClasses.ok });
  }

  return badges;
}

function ShopifyBrandRewardsPanel({ onConnectionChanged }: { onConnectionChanged?: () => void }) {
  const brandFetch = useBrandFetch();
  const [brand, setBrand] = useState<ShopifyStatus>(null);
  const [offers, setOffers] = useState<RewardOffer[]>([]);
  const [products, setProducts] = useState<ShopifyProduct[]>([]);
  const [form, setForm] = useState<OfferFormState>(defaultForm);
  // Last loaded/saved form values; the form is dirty when it differs from them.
  const [savedForm, setSavedForm] = useState<OfferFormState>(defaultForm);
  const [editingOfferId, setEditingOfferId] = useState<string | null>(null);
  const { guard, dialog: discardDialog } = useDiscardGuard();
  const [loading, setLoading] = useState(true);
  const [loadingProducts, setLoadingProducts] = useState(false);
  // Products are fetched only when the brand chooses specific products. A product
  // failure is shown inside the picker and never touches the connection status.
  const [productsRequested, setProductsRequested] = useState(false);
  const [productsError, setProductsError] = useState<OperationFailureView | null>(null);
  // UI-only name filter for the product picker; selections are never affected by it.
  const [productQuery, setProductQuery] = useState("");
  const [statusLoadFailed, setStatusLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [disablingId, setDisablingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const isConnected =
    brand?.shopifyConnectionStatus === "CONNECTED" &&
    Boolean(brand.shopifyShopDomain) &&
    brand.hasShopifyAccessToken;
  const statusView = describeConnectionStatus({
    load: statusLoadFailed ? "error" : "ok",
    provider: "SHOPIFY",
    // CONNECTED without a usable credential is not usable: say so with the reconnect action.
    status:
      brand?.shopifyConnectionStatus === "CONNECTED" && !isConnected
        ? "REQUIRES_RECONNECT"
        : (brand?.shopifyConnectionStatus ?? null),
  });
  useUnsavedChanges(snapshotOf(form) !== snapshotOf(savedForm));
  const selectedProductSet = useMemo(
    () => new Set(form.selectedProductGids),
    [form.selectedProductGids],
  );
  const offerProductsByGid = useMemo(() => {
    const map = new Map<string, RewardProduct>();

    for (const offer of offers) {
      for (const product of offer.products) {
        map.set(product.shopifyProductGid, product);
      }
    }

    return map;
  }, [offers]);

  // Selected products stay listed as chips even when the name filter hides them
  // from the list below, so a filtered-out selection is never invisible.
  const selectedProductChips = useMemo(() => {
    const catalogTitles = new Map(products.map((product) => [product.shopifyProductGid, product.title]));
    return form.selectedProductGids.map((gid) => ({
      gid,
      title: catalogTitles.get(gid) || offerProductsByGid.get(gid)?.title || gid,
    }));
  }, [products, form.selectedProductGids, offerProductsByGid]);
  const productQueryText = productQuery.trim().toLowerCase();
  const visibleProducts = useMemo(
    () =>
      productQueryText
        ? products.filter((product) => product.title.toLowerCase().includes(productQueryText))
        : products,
    [products, productQueryText],
  );

  const editingOffer = useMemo(
    () => offers.find((offer) => offer.id === editingOfferId) || null,
    [offers, editingOfferId],
  );
  const editingReasons = editingOffer?.computedCompatibility.reasons || [];
  const editingNeedsCurrencyReview = editingReasons.includes(
    "CURRENCY_REVIEW_REQUIRED",
  );
  const editingNeedsProductReselection = editingReasons.includes(
    "PRODUCT_RESELECTION_REQUIRED",
  );
  const editingHasUnknownSource = editingReasons.includes(
    "UNKNOWN_SOURCE_STORE",
  );
  const currencyBlocksSave =
    editingNeedsCurrencyReview && !form.currencyReviewAcknowledged;
  const productsBlockSave =
    editingNeedsProductReselection && form.selectedProductGids.length === 0;
  const saveDisabledByCompatibility = currencyBlocksSave || productsBlockSave;
  const activeDisabledByCompatibility =
    editingNeedsCurrencyReview || editingNeedsProductReselection;

  async function loadPage() {
    setLoading(true);
    setError(null);
    setStatusLoadFailed(false);

    try {
      const [status, offerData] = await Promise.all([
        // A status failure must read "Status unavailable", not a generic page error
        // and never a stale "Connected".
        fetchJson<ShopifyStatus>("/api/brand/shopify/status").catch(() => {
          setStatusLoadFailed(true);
          return null;
        }),
        fetchJson<RewardOffer[]>("/api/brand/rewards/offers"),
      ]);
      setBrand(status);
      setOffers(offerData);
      if (status?.shopifyCurrencyCode) {
        const currencyCode = status.shopifyCurrencyCode;
        setForm((f) => ({
          ...f,
          currencyCode,
        }));
        setSavedForm((f) => ({
          ...f,
          currencyCode,
        }));
      }
    } catch (loadError) {
      setError(getErrorMessage(loadError, "Failed to load reward offers."));
    } finally {
      setLoading(false);
    }
  }

  /**
   * Re-reads the shared connection status (the form here and the workspace banner both follow it)
   * without touching the selected provider or any form field. Returns the fresh status, or null
   * when it could not be read.
   */
  async function refreshConnectionStatus(): Promise<StatusConnectionState | null> {
    try {
      const status = await fetchJson<ShopifyStatus>("/api/brand/shopify/status");
      setBrand(status);
      setStatusLoadFailed(false);
      onConnectionChanged?.();
      return status?.shopifyConnectionStatus ?? null;
    } catch {
      return null;
    }
  }

  async function loadProducts() {
    // A request that succeeds after a failure is a recovery: the connection may have healed.
    const recovering = productsError !== null;
    setProductsRequested(true);
    setLoadingProducts(true);
    setProductsError(null);

    try {
      const productData = await fetchJson<ShopifyProduct[]>(
        "/api/brand/shopify/products",
      );
      setProducts(productData);
      if (recovering) void refreshConnectionStatus();
    } catch (productError) {
      // The failure may be the first sign the connection broke; judge it against fresh status.
      setProductsError(
        await describeProviderFailureAfterRefresh({
          provider: "SHOPIFY",
          httpStatus: productError instanceof RequestError ? productError.status : null,
          code: productError instanceof RequestError ? productError.code : null,
          refresh: refreshConnectionStatus,
        }),
      );
    } finally {
      setLoadingProducts(false);
    }
  }

  useEffect(() => {
    void loadPage();
  }, []);

  // Opening the page or the form never imports products. They load once, when
  // the brand picks (or is already editing) a "selected products" offer.
  useEffect(() => {
    if (form.appliesTo === "SPECIFIC_PRODUCTS" && isConnected && !productsRequested) {
      void loadProducts();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.appliesTo, isConnected, productsRequested]);

  function updateForm<K extends keyof OfferFormState>(
    key: K,
    value: OfferFormState[K],
  ) {
    setForm((current) => ({
      ...current,
      [key]: value,
      ...(key === "appliesTo" && value === "ALL_PRODUCTS"
        ? { selectedProductGids: [] }
        : {}),
    }));
  }

  function toggleProduct(product: ShopifyProduct, checked: boolean) {
    setForm((current) => {
      const next = checked
          ? Array.from(
              new Set([...current.selectedProductGids, product.shopifyProductGid]),
            )
          : current.selectedProductGids.filter(
              (gid) => gid !== product.shopifyProductGid,
            );

      return {
        ...current,
        selectedProductGids: next,
      };
    });
  }

  function removeSelectedProduct(gid: string) {
    setForm((current) => ({
      ...current,
      selectedProductGids: current.selectedProductGids.filter((selected) => selected !== gid),
    }));
  }

  function acknowledgeCurrencyChange() {
    if (!brand?.shopifyCurrencyCode) return;
    const currentStoreCurrency = brand.shopifyCurrencyCode;

    setForm((current) => ({
      ...current,
      currencyCode: currentStoreCurrency,
      isActive: false,
      currencyReviewAcknowledged: true,
    }));
  }

  function editOffer(offer: RewardOffer) {
    setEditingOfferId(offer.id);
    const needsProductReselection = offer.computedCompatibility.reasons.includes(
      "PRODUCT_RESELECTION_REQUIRED",
    );
    const nextForm: OfferFormState = {
      title: offer.title,
      description: offer.description || "",
      isActive: offer.isActive,
      pointsCost: String(offer.pointsCost),
      discountType: offer.discountType || "FIXED_AMOUNT",
      discountAmount: offer.discountType === "PERCENTAGE" ? "" : centsToDollars(offer.discountAmountCents),
      discountPercentage: offer.discountType === "PERCENTAGE" && offer.discountPercentageBasisPoints
        ? String(offer.discountPercentageBasisPoints / 100)
        : "",
      currencyCode: offer.currencyCode,
      claimStartsAt: toInputDateTime(offer.claimStartsAt),
      claimEndsAt: toInputDateTime(offer.claimEndsAt),
      codeValidDays: String(offer.codeValidDays),
      appliesTo: offer.appliesTo,
      minimumSubtotal: centsToDollars(offer.minimumSubtotalCents),
      codePrefix: offer.codePrefix || "",
      maxTotalRedemptions: offer.maxTotalRedemptions
        ? String(offer.maxTotalRedemptions)
        : "",
      maxRedemptionsPerUser: offer.maxRedemptionsPerUser
        ? String(offer.maxRedemptionsPerUser)
        : "",
      // Stale/incompatible product selections are never carried forward as
      // if they were still valid — the merchant must actively reselect from
      // the current-store picker below.
      selectedProductGids: needsProductReselection
        ? []
        : offer.products.map((product) => product.shopifyProductGid),
      currencyReviewAcknowledged: false,
    };
    setForm(nextForm);
    setSavedForm(nextForm);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function resetForm() {
    setEditingOfferId(null);
    const nextForm = {
      ...defaultForm,
      currencyCode: brand?.shopifyCurrencyCode || "CAD",
    };
    setForm(nextForm);
    setSavedForm(nextForm);
  }

  async function saveOffer() {
    setSaving(true);
    setError(null);
    setMessage(null);

    if (saveDisabledByCompatibility) {
      setError("Resolve the compatibility issue above before saving.");
      setSaving(false);
      return;
    }

    if (form.discountType === "FIXED_AMOUNT") {
      if (form.currencyCode !== "CAD" && form.currencyCode !== "USD") {
        setError("Fixed rewards currently support CAD and USD stores only.");
        setSaving(false);
        return;
      }
      const amt = Number(form.discountAmount);
      if (Number.isNaN(amt) || amt <= 0) {
        setError("Discount amount must be a positive number.");
        setSaving(false);
        return;
      }
    } else {
      const pct = Number(form.discountPercentage);
      if (Number.isNaN(pct) || pct <= 0 || pct > 100) {
        setError("Discount percentage must be greater than 0 and no greater than 100.");
        setSaving(false);
        return;
      }
      const decimalStr = form.discountPercentage.split(".")[1];
      if (decimalStr && decimalStr.length > 2) {
        setError("Discount percentage supports up to 2 decimal places only.");
        setSaving(false);
        return;
      }
    }

    const productCatalog = new Map(
      products.map((product) => [product.shopifyProductGid, product]),
    );
    const selectedProducts = form.selectedProductGids.map((gid) => {
      const product = productCatalog.get(gid);
      const existingProduct = offerProductsByGid.get(gid);

      return {
        shopifyProductGid: gid,
        title: product?.title || existingProduct?.title || null,
        imageUrl: product?.imageUrl || existingProduct?.imageUrl || null,
        productUrl: product?.productUrl || existingProduct?.productUrl || null,
      };
    });

    try {
      await brandFetch(
        editingOfferId
          ? `/api/brand/rewards/offers/${editingOfferId}`
          : "/api/brand/rewards/offers",
        {
          method: editingOfferId ? "PUT" : "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            title: form.title,
            description: form.description,
            isActive: form.isActive,
            pointsCost: Number(form.pointsCost),
            discountType: form.discountType,
            discountAmountCents: form.discountType === "PERCENTAGE"
              ? null
              : dollarsToCents(form.discountAmount),
            discountPercentageBasisPoints: form.discountType === "PERCENTAGE"
              ? Math.round(Number(form.discountPercentage) * 100)
              : null,
            currencyCode: form.currencyCode || "CAD",
            claimStartsAt: form.claimStartsAt || null,
            claimEndsAt: form.claimEndsAt || null,
            codeValidDays: Number(form.codeValidDays || 30),
            appliesTo: form.appliesTo,
            minimumSubtotalCents: form.minimumSubtotal
              ? dollarsToCents(form.minimumSubtotal)
              : null,
            codePrefix: form.codePrefix || null,
            maxTotalRedemptions: form.maxTotalRedemptions
              ? Number(form.maxTotalRedemptions)
              : null,
            maxRedemptionsPerUser: form.maxRedemptionsPerUser
              ? Number(form.maxRedemptionsPerUser)
              : null,
            products: selectedProducts,
            currencyReviewAcknowledged: form.currencyReviewAcknowledged,
          }),
        },
      );
      setMessage(editingOfferId ? "Reward offer updated." : "Reward offer created.");
      resetForm();
      await loadPage();
    } catch (saveError) {
      setError(getErrorMessage(saveError, "Failed to save reward offer."));
    } finally {
      setSaving(false);
    }
  }

  async function disableOffer(offerId: string) {
    setDisablingId(offerId);
    setError(null);
    setMessage(null);

    try {
      await brandFetch(`/api/brand/rewards/offers/${offerId}`, {
        method: "PATCH",
      });
      setMessage("Reward offer disabled.");
      await loadPage();
    } catch (disableError) {
      setError(getErrorMessage(disableError, "Failed to disable offer."));
    } finally {
      setDisablingId(null);
    }
  }

  return (
    <>
      {discardDialog}
      {loading ? (
        <div className="rounded-2xl border border-edge/15 bg-glass-6 px-5 py-4 backdrop-blur-xl">
          <p className="text-sm text-copy-65">Loading rewards...</p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-2xl border border-edge/15 bg-glass-6 p-5 backdrop-blur-xl">
              <p className="text-sm text-copy-55">Shopify status</p>
              <p className="mt-2 text-2xl font-semibold">
                {statusView.label}
              </p>
            </div>
            <div className="rounded-2xl border border-edge/15 bg-glass-6 p-5 backdrop-blur-xl">
              <p className="text-sm text-copy-55">Shop domain</p>
              <p className="mt-2 truncate text-sm font-medium text-copy-85">
                {brand?.shopifyShopDomain || "Not set"}
              </p>
            </div>
            <div className="rounded-2xl border border-edge/15 bg-glass-6 p-5 backdrop-blur-xl">
              <p className="text-sm text-copy-55">Offers</p>
              <p className="mt-2 text-2xl font-semibold tabular-nums">{offers.length}</p>
            </div>
          </div>

          {statusLoadFailed ? (
            <div
              role="note"
              className="flex flex-col gap-3 rounded-2xl border border-amber-400/25 bg-amber-500/10 px-5 py-3.5 text-sm backdrop-blur-xl sm:flex-row sm:items-center sm:justify-between"
            >
              <p className="text-amber-800 dark:text-amber-100">
                {statusView.headline}. {statusView.detail}
              </p>
              {statusView.action?.kind === "retry" ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void loadPage()}
                  className="shrink-0 rounded-full border-amber-400/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-200"
                >
                  {statusView.action.label}
                </Button>
              ) : null}
            </div>
          ) : null}

          {error ? (
            <div className="rounded-2xl border border-red-400/25 bg-red-500/10 px-5 py-3.5 text-sm text-red-700 dark:text-red-200">
              {error}
            </div>
          ) : null}
          {message ? (
            <div className="rounded-2xl border border-emerald-400/25 bg-emerald-500/10 px-5 py-3.5 text-sm text-emerald-700 dark:text-emerald-200">
              {message}
            </div>
          ) : null}
        </div>
      )}

      <div className="rounded-2xl border border-edge/15 bg-glass-6 p-5 backdrop-blur-xl">
        <h2 className="text-lg font-semibold">Reward offers</h2>
        <p className="mt-1 text-sm text-copy-55">
          Disable offers when they should no longer be claimable. Enabled means
          enabled by Brand Admin; Claimable means users can currently redeem it.
        </p>

        <div className="mt-4 space-y-4">
          {offers.length === 0 ? (
            <div className="rounded-xl border border-dashed border-edge/10 bg-inset/20 px-4 py-3.5 text-sm text-copy-55">
              No reward offers created yet.
            </div>
          ) : (
            offers.map((offer) => (
              <div
                key={offer.id}
                className="rounded-3xl border border-edge/10 bg-inset/20 p-5"
              >
                <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-3">
                      <h3 className="text-xl font-semibold">{offer.title}</h3>
                      <span
                        className={`rounded-full border px-3 py-1 text-xs ${getAvailabilityBadgeClass(
                          offer.computedAvailability.status,
                        )}`}
                      >
                        {offer.computedAvailability.label}
                      </span>
                      {offer.isActive &&
                      offer.computedAvailability.status !== "CLAIMABLE" ? (
                        <span className="rounded-full border border-edge/10 bg-glass-5 px-3 py-1 text-xs text-copy-45">
                          Active
                        </span>
                      ) : null}
                      {getCompatibilityBadges(
                        offer.computedCompatibility,
                        offer.isActive,
                      ).map((badge) => (
                        <span
                          key={badge.label}
                          className={`rounded-full border px-3 py-1 text-xs ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      ))}
                    </div>
                    <p className="mt-2 text-sm text-copy-55">
                      {offer.pointsCost} points for{" "}
                      {offer.discountType === "PERCENTAGE"
                        ? `${formatRewardPercentage(offer.discountPercentageBasisPoints)} off`
                        : `${formatRewardMoney(offer.discountAmountCents, offer.currencyCode)} off`}
                    </p>
                    {offer.computedCompatibility.reasons.includes("CURRENCY_REVIEW_REQUIRED") && (
                      <p className="mt-2 text-sm font-semibold text-red-700 dark:text-red-400">
                        Currency mismatch: store is{" "}
                        {offer.computedCompatibility.currentStoreCurrency}, offer
                        is {offer.currencyCode}. Redemptions are blocked. Edit
                        this offer to review the currency.
                      </p>
                    )}
                    <p className="mt-2 text-sm text-copy-45">
                      Claim by {formatDate(offer.claimEndsAt)}. Code expires{" "}
                      {offer.codeValidDays} days after claim.
                    </p>
                    <p className="mt-2 text-xs uppercase tracking-[0.18em] text-copy-35">
                      {offer.appliesTo === "ALL_PRODUCTS"
                        ? "All products"
                        : `${offer.products.length} selected products`}
                    </p>
                  </div>

                  <div className="grid min-w-[280px] grid-cols-2 gap-3 text-sm">
                    <div className="rounded-2xl border border-edge/10 bg-glass-5 p-3">
                      <p className="text-copy-45">Issued</p>
                      <p className="mt-1 text-xl font-semibold">
                        {offer.stats?.totalIssued || 0}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-edge/10 bg-glass-5 p-3">
                      <p className="text-copy-45">Used</p>
                      <p className="mt-1 text-xl font-semibold">
                        {offer.stats?.usedCount || 0}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-edge/10 bg-glass-5 p-3">
                      <p className="text-copy-45">Expired</p>
                      <p className="mt-1 text-xl font-semibold">
                        {offer.stats?.expiredCount || 0}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-edge/10 bg-glass-5 p-3">
                      <p className="text-copy-45">Failed</p>
                      <p className="mt-1 text-xl font-semibold">
                        {offer.stats?.failedCount || 0}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => guard(() => editOffer(offer))}
                    className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
                  >
                    <Pencil className="h-4 w-4" />
                    Edit
                  </Button>
                  <ConfirmDestructive
                    title={`Disable "${offer.title}"?`}
                    description="Customers can no longer redeem this reward offer. Past redemptions are kept."
                    confirmLabel="Disable offer"
                    onConfirm={() => disableOffer(offer.id)}
                    trigger={
                      <Button
                        type="button"
                        variant="destructive"
                        disabled={!offer.isActive || disablingId === offer.id}
                        className="rounded-full border border-red-500/40 bg-red-500 text-white hover:bg-red-500/90"
                      >
                        <Power className="h-4 w-4" />
                        {disablingId === offer.id ? "Disabling..." : "Disable"}
                      </Button>
                    }
                  />
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-edge/15 bg-glass-6 p-5 backdrop-blur-xl">
        <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
          <div>
            <h2 className="text-lg font-semibold">
              {editingOfferId ? "Edit reward offer" : "Create reward offer"}
            </h2>
            <p className="mt-1 text-sm text-copy-55">
              Codes are single-use globally and manually copied into Shopify
              checkout. Enabled means you switched it on; Claimable means
              users can currently redeem it.
            </p>
          </div>
          {editingOfferId ? (
            <Button
              type="button"
              variant="outline"
              onClick={resetForm}
              className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
            >
              Cancel edit
            </Button>
          ) : null}
        </div>

        <div className="mt-5 grid items-start gap-4 lg:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="block text-xs font-medium text-copy-70">Title</span>
            <Input
              value={form.title}
              onChange={(event) => updateForm("title", event.target.value)}
              placeholder="100 points = CAD $10 off"
              className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="block text-xs font-medium text-copy-70">Discount type</span>
            <div className="relative">
              <select
                value={form.discountType}
                onChange={(event) =>
                  updateForm(
                    "discountType",
                    event.target.value as OfferFormState["discountType"],
                  )
                }
                className="block h-9 w-full appearance-none rounded-lg border border-edge/15 bg-inset/20 pl-3 pr-9 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <option value="FIXED_AMOUNT">Fixed amount</option>
                <option value="PERCENTAGE">Percentage</option>
              </select>
              <ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-copy-55" />
            </div>
          </label>
          <label className="block space-y-1.5">
            <span className="block text-xs font-medium text-copy-70">Currency</span>
            <div className="relative">
              <select
                value={form.currencyCode}
                disabled
                className="block h-9 w-full cursor-not-allowed appearance-none rounded-lg border border-edge/15 bg-inset/20 pl-3 pr-9 text-sm font-normal text-copy-50"
              >
                <option value="CAD">CAD</option>
                <option value="USD">USD</option>
                {form.currencyCode && form.currencyCode !== "CAD" && form.currencyCode !== "USD" && (
                  <option value={form.currencyCode}>{form.currencyCode}</option>
                )}
              </select>
              <ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-copy-40" />
            </div>
            <p className="text-xs text-copy-45">
              Fixed discounts use your Shopify store currency.
            </p>
          </label>

          {editingNeedsCurrencyReview && brand?.shopifyCurrencyCode ? (
            <div className="lg:col-span-2 rounded-2xl border border-amber-300/25 bg-amber-300/10 p-4 text-sm text-amber-700 dark:text-amber-100">
              <p className="font-semibold">Needs currency review</p>
              <p className="mt-1">
                This reward was configured for {editingOffer?.currencyCode}, but
                the connected Shopify store uses {brand.shopifyCurrencyCode}.
              </p>
              {!form.currencyReviewAcknowledged ? (
                <Button
                  type="button"
                  onClick={acknowledgeCurrencyChange}
                  className="mt-3 rounded-full border border-amber-300/40 bg-amber-300/20 text-amber-50 hover:bg-amber-300/30"
                >
                  Use {brand.shopifyCurrencyCode} for this offer
                </Button>
              ) : (
                <p className="mt-3 text-emerald-700 dark:text-emerald-200">
                  Currency set to {form.currencyCode}. Save this offer, then
                  activate it in a separate step.
                </p>
              )}
              <details className="mt-3 text-xs text-amber-700 dark:text-amber-200/80">
                <summary className="cursor-pointer select-none">
                  Why is this needed?
                </summary>
                <p className="mt-1">
                  The amount has not been converted using an exchange rate.
                  Review the {brand.shopifyCurrencyCode} amount before
                  activating this offer.
                </p>
              </details>
              {editingOffer && form.title.includes(editingOffer.currencyCode) ? (
                <p className="mt-3 text-amber-700 dark:text-amber-200">
                  The reward title still mentions {editingOffer.currencyCode}.
                  Review the title before saving.
                </p>
              ) : null}
            </div>
          ) : null}

          {form.discountType === "FIXED_AMOUNT" ? (
            <label className="block space-y-1.5">
              <span className="block text-xs font-medium text-copy-70">Discount amount</span>
              <div className="relative flex items-center">
                <Input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={form.discountAmount}
                  onChange={(event) =>
                    updateForm("discountAmount", event.target.value)
                  }
                  placeholder="10.00"
                  className="h-9 w-full rounded-lg border-edge/15 bg-inset/20 pr-12 text-ink"
                />
                <span className="pointer-events-none absolute right-3 text-xs text-copy-45">{form.currencyCode}</span>
              </div>
            </label>
          ) : (
            <label className="block space-y-1.5">
              <span className="block text-xs font-medium text-copy-70">Discount percentage</span>
              <div className="relative flex items-center">
                <Input
                  type="number"
                  min="0.01"
                  max="100"
                  step="0.01"
                  value={form.discountPercentage}
                  onChange={(event) =>
                    updateForm("discountPercentage", event.target.value)
                  }
                  placeholder="15"
                  className="h-9 w-full rounded-lg border-edge/15 bg-inset/20 pr-8 text-ink"
                />
                <span className="pointer-events-none absolute right-3 text-xs text-copy-45">%</span>
              </div>
            </label>
          )}
          {form.discountType === "FIXED_AMOUNT" && form.currencyCode !== "CAD" && form.currencyCode !== "USD" && (
            <div className="rounded-2xl border border-red-300/20 bg-red-300/10 p-3 text-sm text-red-700 dark:text-red-200 lg:col-span-2">
              Fixed rewards currently support CAD and USD stores only. Please choose Percentage discount type or connect a CAD/USD store.
            </div>
          )}
          <label className="block space-y-1.5 lg:col-span-2">
            <span className="block text-xs font-medium text-copy-70">Description</span>
            <Textarea
              value={form.description}
              onChange={(event) =>
                updateForm("description", event.target.value)
              }
              placeholder="Reward details shown to users."
              className="min-h-24 rounded-lg border-edge/15 bg-inset/20 text-ink"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="block text-xs font-medium text-copy-70">Points cost</span>
            <Input
              type="number"
              min="1"
              value={form.pointsCost}
              onChange={(event) => updateForm("pointsCost", event.target.value)}
              className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="block text-xs font-medium text-copy-70">Claim starts at</span>
            <input
              type="datetime-local"
              value={form.claimStartsAt}
              onChange={(event) =>
                updateForm("claimStartsAt", event.target.value)
              }
              className="block h-9 w-full rounded-lg border border-edge/15 bg-inset/20 px-3 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="block text-xs font-medium text-copy-70">Claim ends at</span>
            <input
              type="datetime-local"
              value={form.claimEndsAt}
              onChange={(event) => updateForm("claimEndsAt", event.target.value)}
              className="block h-9 w-full rounded-lg border border-edge/15 bg-inset/20 px-3 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="block text-xs font-medium text-copy-70">Code valid days after claim</span>
            <Input
              type="number"
              min="1"
              max="365"
              value={form.codeValidDays}
              onChange={(event) =>
                updateForm("codeValidDays", event.target.value)
              }
              className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="block text-xs font-medium text-copy-70">Applies to</span>
            <div className="relative">
              <select
                value={form.appliesTo}
                onChange={(event) =>
                  updateForm(
                    "appliesTo",
                    event.target.value as OfferFormState["appliesTo"],
                  )
                }
                className="block h-9 w-full appearance-none rounded-lg border border-edge/15 bg-inset/20 pl-3 pr-9 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <option value="ALL_PRODUCTS">All products</option>
                <option value="SPECIFIC_PRODUCTS">Selected products</option>
              </select>
              <ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-copy-55" />
            </div>
          </label>
          <label className="block space-y-1.5">
            <span className="block text-xs font-medium text-copy-70">Minimum subtotal</span>
            <Input
              type="number"
              min="0"
              step="0.01"
              value={form.minimumSubtotal}
              onChange={(event) =>
                updateForm("minimumSubtotal", event.target.value)
              }
              placeholder="Optional"
              className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="block text-xs font-medium text-copy-70">Code prefix</span>
            <Input
              value={form.codePrefix}
              onChange={(event) => updateForm("codePrefix", event.target.value)}
              placeholder="SQRATCH"
              className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="block text-xs font-medium text-copy-70">Max total redemptions</span>
            <Input
              type="number"
              min="1"
              value={form.maxTotalRedemptions}
              onChange={(event) =>
                updateForm("maxTotalRedemptions", event.target.value)
              }
              placeholder="Optional"
              className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="block text-xs font-medium text-copy-70">Max redemptions per user</span>
            <Input
              type="number"
              min="1"
              value={form.maxRedemptionsPerUser}
              onChange={(event) =>
                updateForm("maxRedemptionsPerUser", event.target.value)
              }
              placeholder="Optional"
              className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink"
            />
          </label>
          <label className="flex items-center gap-3 rounded-2xl border border-edge/10 bg-inset/20 p-4 text-sm text-copy-70 lg:col-span-2">
            <Checkbox
              checked={form.isActive}
              onCheckedChange={(checked) => updateForm("isActive", checked === true)}
              disabled={(!isConnected && !form.isActive) || activeDisabledByCompatibility}
              className="border-edge/30 data-[state=checked]:border-emerald-300 data-[state=checked]:bg-emerald-400"
            />
            <span>
              Active offer
              {activeDisabledByCompatibility ? (
                <span className="mt-1 block text-xs text-copy-45">
                  Save the compatibility fix above first, then come back and
                  activate this offer in a separate step.
                </span>
              ) : null}
            </span>
          </label>
        </div>

        {form.appliesTo === "SPECIFIC_PRODUCTS" ? (
          <div className="mt-6 rounded-3xl border border-edge/10 bg-inset/20 p-4">
            {editingNeedsProductReselection ? (
              <div className="mb-4 rounded-2xl border border-amber-300/25 bg-amber-300/10 p-4 text-sm text-amber-700 dark:text-amber-100">
                <p className="font-semibold">Product reselection required</p>
                <p className="mt-1">
                  {editingHasUnknownSource
                    ? "The selected products belong to an unknown Shopify store."
                    : "The selected products belong to a different Shopify store."}{" "}
                  Select at least one product from the currently connected
                  store below.
                </p>
                {editingOffer && editingOffer.products.length > 0 ? (
                  <div className="mt-3">
                    <p className="text-xs uppercase tracking-wide text-amber-700 dark:text-amber-200/70">
                      Previous selections (unavailable)
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {editingOffer.products.map((product) => (
                        <span
                          key={product.shopifyProductGid}
                          className="rounded-full border border-edge/10 bg-glass-5 px-3 py-1 text-xs text-copy-40 line-through"
                        >
                          {product.title || product.shopifyProductGid}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div>
                <h3 className="font-semibold">Selected Shopify products</h3>
                <p className="mt-1 text-sm text-copy-55">
                  Select products by Shopify product GID.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => void loadProducts()}
                disabled={loadingProducts || !isConnected}
                className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
              >
                <RefreshCw className="h-4 w-4" />
                {loadingProducts ? "Loading..." : "Refresh products"}
              </Button>
            </div>

            {productsError ? (
              <div role="alert" className="mt-4 rounded-2xl border border-amber-300/20 bg-amber-300/10 p-4 text-sm text-amber-700 dark:text-amber-100">
                <p>{productsError.message}</p>
                {productsError.reconnect ? (
                  <a className="mt-2 inline-block underline" href={productsError.reconnect.href}>
                    {productsError.reconnect.label}
                  </a>
                ) : null}
                {productsError.retry ? (
                  <button type="button" className="mt-2 inline-block underline" onClick={() => void loadProducts()} disabled={loadingProducts}>
                    Try again
                  </button>
                ) : null}
              </div>
            ) : null}

            {products.length > 0 ? (
              <div className="mt-4 space-y-3">
                <Input
                  type="search"
                  aria-label="Search products"
                  placeholder="Search products by name"
                  value={productQuery}
                  onChange={(event) => setProductQuery(event.target.value)}
                  className="h-9 rounded-lg border-edge/15 bg-inset/20 text-sm text-ink focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                />
                {selectedProductChips.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs tabular-nums text-copy-60">
                      Selected ({selectedProductChips.length})
                    </span>
                    {selectedProductChips.map((item) => (
                      <span
                        key={item.gid}
                        className="inline-flex max-w-full items-center gap-1 rounded-full border border-edge/15 bg-glass-6 py-1 pl-3 pr-1 text-xs text-ink"
                      >
                        <span className="min-w-0 break-words">{item.title}</span>
                        <button
                          type="button"
                          aria-label={`Remove ${item.title} from selection`}
                          onClick={() => removeSelectedProduct(item.gid)}
                          className="rounded-full p-1 text-copy-60 hover:bg-glass-10 hover:text-ink focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="mt-4 grid max-h-[520px] gap-3 overflow-y-auto pr-1 lg:grid-cols-2">
              {products.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-edge/10 p-4 text-sm text-copy-55">
                  No Shopify products loaded.
                </div>
              ) : visibleProducts.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-edge/10 p-4 text-sm text-copy-55 lg:col-span-2">
                  No products match
                </div>
              ) : (
                visibleProducts.map((product) => (
                  <label
                    key={product.shopifyProductGid}
                    className="flex cursor-pointer gap-4 rounded-2xl border border-edge/10 bg-card dark:bg-[#111528] p-3"
                  >
                    <Checkbox
                      checked={selectedProductSet.has(product.shopifyProductGid)}
                      onCheckedChange={(checked) =>
                        toggleProduct(product, checked === true)
                      }
                      className="mt-1 border-edge/30 data-[state=checked]:border-emerald-300 data-[state=checked]:bg-emerald-400"
                    />
                    {product.imageUrl ? (
                      <Image
                        src={product.imageUrl}
                        alt={product.title}
                        width={64}
                        height={64}
                        className="h-16 w-16 rounded-xl object-cover"
                      />
                    ) : (
                      <div className="flex h-16 w-16 items-center justify-center rounded-xl bg-glass-8 text-copy-35">
                        <Package className="h-5 w-5" />
                      </div>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">
                        {product.title}
                      </span>
                      <span className="mt-1 block truncate text-xs text-copy-45">
                        {product.shopifyProductGid}
                      </span>
                    </span>
                  </label>
                ))
              )}
            </div>
          </div>
        ) : null}

        <div className="mt-6 flex flex-wrap gap-3">
          <Button
            type="button"
            onClick={() => void saveOffer()}
            disabled={
              saving ||
              (!isConnected && (!editingOfferId || form.isActive)) ||
              saveDisabledByCompatibility
            }
            className="rounded-full border border-edge bg-primary text-primary-foreground hover:bg-primary/90"
          >
            <Gift className="h-4 w-4" />
            {saving
              ? "Saving..."
              : editingOfferId
                ? "Save reward offer"
                : "Create reward offer"}
          </Button>
        </div>
      </div>
    </>
  );
}

type ProviderKey = "SHOPIFY" | "COMMERCE7";
type ProviderPresence = { provider: ProviderKey; offerCount: number; claimCount: number; visible: boolean; connection: { status: string; displayName: string; usable: boolean } | null };
const PROVIDER_LABEL: Record<ProviderKey, string> = PROVIDER_LABELS;
const PROVIDER_DESCRIPTION: Record<ProviderKey, string> = {
  SHOPIFY: "Create Shopify discount offers that customers can claim with SQRATCH points.",
  COMMERCE7: "Create Commerce7 rewards that customers can claim with SQRATCH points.",
};
const asProvider = (value: string | null): ProviderKey | null => (value === "SHOPIFY" || value === "COMMERCE7" ? value : null);

function RewardsWorkspace() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [presence, setPresence] = useState<ProviderPresence[] | null>(null);
  const [presenceFailed, setPresenceFailed] = useState(false);
  const loadPresence = useCallback(() => {
    setPresenceFailed(false);
    // Read once per visit (Retry re-reads). The workspace never re-reads this to move the Brand between providers.
    void fetchJson<{ providers: ProviderPresence[] }>("/api/brand/rewards/providers")
      .then((value) => setPresence(value.providers))
      // Never hide a workspace because the check failed: offer both and let the Brand choose,
      // but say plainly that the connection status is unknown instead of pretending it is usable.
      .catch(() => {
        setPresenceFailed(true);
        setPresence((["SHOPIFY", "COMMERCE7"] as const).map((provider) => ({ provider, offerCount: 0, claimCount: 0, visible: true, connection: null })));
      });
  }, []);
  useEffect(() => {
    loadPresence();
  }, [loadPresence]);
  if (!presence) return <p className="p-6" role="status">Loading rewards…</p>;

  const available = presence.filter((entry) => entry.visible).map((entry) => entry.provider);
  // The URL decides. Only with no valid ?provider= does the first listed provider open, and that default is fixed by the
  // Brand's history (connection, offers, claims), which does not disappear when a provider disconnects.
  const requested = asProvider(searchParams.get("provider"));
  const selected: ProviderKey = requested ?? available[0] ?? "SHOPIFY";
  const tabs = (["SHOPIFY", "COMMERCE7"] as const).filter((provider) => available.includes(provider) || provider === selected);
  const current = presence.find((entry) => entry.provider === selected) ?? null;
  const statusView = describeConnectionStatus({
    load: presenceFailed ? "error" : "ok",
    provider: selected,
    status:
      current?.connection?.status === "CONNECTED" && !current.connection.usable
        ? "REQUIRES_RECONNECT"
        : ((current?.connection?.status as StatusConnectionState | undefined) ?? null),
  });
  const select = (provider: ProviderKey) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("provider", provider);
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  };

  return (
    <BrandPageShell title="Rewards" description={PROVIDER_DESCRIPTION[selected]}>
      {tabs.length > 1 && (
        <div role="tablist" aria-label="Rewards provider" className="flex flex-wrap gap-2">
          {tabs.map((provider) => {
            const entry = presence.find((row) => row.provider === provider);
            const usable = entry?.connection?.usable ?? false;
            return (
              <button
                key={provider}
                type="button"
                role="tab"
                aria-selected={provider === selected}
                onClick={() => select(provider)}
                className={`rounded-full border px-4 py-2 text-sm ${provider === selected ? "border-edge/40 bg-glass-10 font-semibold" : "border-edge/10 bg-transparent text-copy-65"}`}
              >
                {PROVIDER_LABEL[provider]}
                {entry && !usable && !presenceFailed ? <span className="ml-2 text-xs text-amber-700 dark:text-amber-200">not connected</span> : null}
              </button>
            );
          })}
        </div>
      )}
      {(presenceFailed || (current && !current.connection?.usable)) && (
        <div
          role="note"
          className="rounded-2xl border border-amber-400/25 bg-amber-500/10 px-5 py-3.5 text-sm backdrop-blur-xl"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-300" />
              <p className="min-w-0 leading-snug text-amber-800 dark:text-amber-100">
                <span className="font-medium">{statusView.headline}.</span>{" "}
                <span className="text-amber-700/90 dark:text-amber-100/80">
                  {statusView.kind === "unavailable"
                    ? statusView.detail
                    : "Past offers and claims stay visible here as read-only history; rewards can't be created or enabled until this is resolved."}
                </span>
              </p>
            </div>
            {statusView.action?.kind === "retry" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={loadPresence}
                className="shrink-0 rounded-full border-amber-400/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-200"
              >
                {statusView.action.label}
              </Button>
            ) : statusView.action && "href" in statusView.action ? (
              <Button
                asChild
                size="sm"
                variant="outline"
                className="shrink-0 rounded-full border-amber-400/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-200"
              >
                <a href={statusView.action.href}>{statusView.action.label}</a>
              </Button>
            ) : null}
          </div>
        </div>
      )}
      {selected === "COMMERCE7" ? <Commerce7BrandRewardsPanel key="COMMERCE7" /> : <ShopifyBrandRewardsPanel key="SHOPIFY" onConnectionChanged={loadPresence} />}
    </BrandPageShell>
  );
}

export default function BrandRewardsPage() {
  return (
    <Suspense fallback={<p className="p-6" role="status">Loading rewards…</p>}>
      <RewardsWorkspace />
    </Suspense>
  );
}
