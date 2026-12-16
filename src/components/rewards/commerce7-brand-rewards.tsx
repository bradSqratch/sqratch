"use client";

import { useDiscardGuard } from "@/hooks/use-discard-guard";
import { useUrlFilters } from "@/hooks/use-url-filters";
import { useBrandFetch } from "@/components/brand/brand-fetch";
import { useCallback, useEffect, useRef, useState } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronDown, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import type { Commerce7RewardEligibility } from "@/lib/commerce7-reward-eligibility";
import { commerce7CouponSupport } from "@/lib/commerce7-coupon-contract";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDestructive } from "@/components/confirm-destructive";
import { snapshotOf, useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { formatRewardMoney } from "@/lib/reward-formatting";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { claimWindowError, claimWindowIso, defaultClaimWindow, toLocalDateTimeInput } from "@/lib/reward-claim-window";
import { COMMERCE7_ACTIVATION_BLOCKER_TEXT, commerce7CouponBlockers, type Commerce7ActivationBlocker, type Commerce7OfferEligibility, type Commerce7OfferEligibilityState } from "@/lib/commerce7-activation";

type Offer = { appliesTo: "ALL_PRODUCTS" | "SPECIFIC_PRODUCTS"; currencyCode: string; id: string; title: string; description: string | null; isActive: boolean; rewardMode: "DISCOUNT" | "EXCLUSIVE_PRODUCT_ACCESS"; pointsCost: number; discountType: "FIXED_AMOUNT" | "PERCENTAGE"; discountAmountCents: number | null; discountPercentageBasisPoints: number | null; minimumSubtotalCents: number | null; maxTotalRedemptions: number; maxRedemptionsPerUser: number; codeValidDays: number; claimStartsAt: string | null; claimEndsAt: string | null; commerce7Config: { eligibilityMode?: Commerce7RewardEligibility | null; discountEnabled?: boolean; exclusiveTagTitle?: string | null }; products: { externalProductId: string }[]; totalClaims: number; issuedCount: number; editable?: boolean; exclusiveAccessStatus?: keyof typeof EXCLUSIVE_STATUS_TEXT | null; exclusiveTagCount?: number; exclusiveSharedProductCount?: number; eligibility?: Commerce7OfferEligibility; _count: { redemptions: number } };
type AccessState = "ACCESS_GRANTED" | "ALREADY_ELIGIBLE" | "WAITING_FOR_CUSTOMER" | "CONFIRMATION_PENDING" | "PROCESSING" | "MANUAL_REVIEW" | "FAILED";
type Claim = { id: string; title: string; status: string; provisioningState: string; providerCustomerId: string | null; providerTagId: string | null; tagTitle: string | null; message: string | null; ownerActive: boolean; canRevoke: boolean; canonicalOrderId: string | null; rewardMode?: Offer["rewardMode"]; accessState?: AccessState | null; membershipGuidance?: keyof typeof MEMBERSHIP_GUIDANCE_TEXT | null; diagnostic?: string | null; purchaseCheckedAt?: string | null; needsManualReview?: boolean };
export type ClaimsPage = { filter: string; nextCursor: string | null; totalCount: number; needsActionCount: number };
export type Commerce7BrandRewardData = { providers: { SHOPIFY: boolean; COMMERCE7: boolean }; connection: { currencyCode: string | null; displayName: string; status: string } | null; readiness: { backendConfigured: boolean; couponContract?: ReturnType<typeof commerce7CouponSupport>; exclusiveMultiTagAccessVerified?: boolean }; offers: Offer[]; claims: Claim[]; offersPage?: { nextCursor: string | null; totalCount: number }; claimsPage?: ClaimsPage; products: { externalId: string; title: string }[]; referencedProducts?: { externalId: string; title: string }[]; productsPage?: { nextCursor: string | null; exclusiveNextCursor: string | null }; exclusiveProducts?: { externalId: string; title: string; tagCount?: number }[]; exclusiveDiagnostics?: { securityUnknownCount: number; lastProductSyncAt: string | null } };
/** One Customer Tag securing the chosen product, resolved live by the server. `id` is only the selector value; never shown. */
type TagOption = { id: string; title: string | null; selectable: boolean; current: boolean; reason: "NOT_FOUND" | "NOT_MANUAL" | "NOT_CUSTOMER" | null; sharedProductCount: number; sharedProductTitles: string[] };
type TagOptions = { productId: string; tagCount: number; multiTagAccessVerified: boolean; preselectedTagId: string | null; tags: TagOption[] };
type Form = { appliesTo: Offer["appliesTo"]; eligibilityMode: Commerce7RewardEligibility; discountEnabled: boolean; title: string; description: string; isActive: boolean; rewardMode: Offer["rewardMode"]; pointsCost: string; discountType: Offer["discountType"]; amount: string; percent: string; minimum: string; maxTotal: string; maxUser: string; validDays: string; starts: string; ends: string; productIds: string[]; exclusiveTagId: string; legacyClaimant: boolean; confirmPublic: boolean };
const initial: Form = { appliesTo: "ALL_PRODUCTS", eligibilityMode: "ANYONE_WITH_CODE", discountEnabled: true, title: "", description: "", isActive: false, rewardMode: "DISCOUNT", pointsCost: "100", discountType: "FIXED_AMOUNT", amount: "10.00", percent: "15", minimum: "", maxTotal: "25", maxUser: "1", validDays: "30", starts: "", ends: "", productIds: [], exclusiveTagId: "", legacyClaimant: false, confirmPublic: false };
/** A new reward's form, with the claim window prefilled from the clock at the moment the form is created. */
function newRewardForm(): Form { return { ...initial, ...defaultClaimWindow(new Date()) }; }
const CLAIM_FILTERS: [string, string][] = [["ALL", "All claims (needing action first)"], ["NEEDS_ACTION", "Needs action"], ["POINTS_DEBITED", "Points debited"], ["ISSUED", "Issued"], ["USED", "Used"], ["EXPIRED", "Expired"], ["FAILED", "Failed"], ["REFUNDED", "Refunded"], ["CANCELLED", "Cancelled"], ["PENDING", "Pending"]];
const STATUS_BADGE = { active: "border-emerald-300/30 bg-emerald-300/10 text-emerald-700 dark:text-emerald-100", inactive: "border-edge/20 text-muted-foreground" } as const;
/** Current claim eligibility, shown beside (never instead of) the stored Active/Inactive badge. */
const ELIGIBILITY_BADGE: Record<Commerce7OfferEligibilityState, { label: string; className: string } | null> = {
  READY: { label: "Claimable now", className: "border-emerald-300/30 text-emerald-700 dark:text-emerald-100" },
  NOT_STARTED: { label: "Claim window not started", className: "border-edge/20 text-muted-foreground" },
  ENDED: { label: "Claim window ended", className: "border-edge/20 text-muted-foreground" },
  SOLD_OUT: { label: "All claims reserved", className: "border-edge/20 text-muted-foreground" },
  BLOCKED: { label: "New claims paused", className: "border-amber-300/40 bg-amber-300/10 text-amber-700 dark:text-amber-100" },
  INACTIVE: null,
};
const CANNOT_ENABLE_BADGE = { label: "Cannot be enabled yet", className: "border-amber-300/40 bg-amber-300/10 text-amber-700 dark:text-amber-100" };
const BLOCKER_BOX = "rounded-lg border border-amber-300/30 bg-amber-300/10 p-3 text-sm";
/** Bounded purchase-check progress the reward-order observer records on a claim (closed tokens, no customer data). */
const PURCHASE_CHECK_TEXT: Record<string, string> = {
  "PURCHASE_CHECK:NO_MATCHING_ORDER": "No imported Commerce7 order uses this coupon yet. Orders reach SQRATCH through the Order Update webhook or Order Operations; if the order exists in Commerce7, import it with Order Operations → Custom Range covering the order time.",
  "PURCHASE_CHECK:COUPON_IDENTITY_UNCONFIRMED": "An imported order shows this code, but its coupon identity could not be confirmed, so it is not marked used. Send SQRATCH support a redacted Commerce7 order GET (coupons section only).",
  "PURCHASE_CHECK:ORDER_VERSION_STALE": "The imported order is older than Commerce7's latest version; it is rechecked after the next order update or Custom Range import.",
  "PURCHASE_CHECK:ORDER_NOT_ELIGIBLE": "The order using this code is not paid, or was cancelled, so the coupon is not marked used.",
  "PURCHASE_CHECK:PROVIDER_UNAVAILABLE": "Commerce7 could not be reached during the last purchase check; it will retry automatically.",
};
function claimWindowText(offer: Pick<Offer, "claimStartsAt" | "claimEndsAt">) {
  const format = (value: string) => new Date(value).toLocaleString();
  if (!offer.claimStartsAt && !offer.claimEndsAt) return "Claim window: open";
  if (!offer.claimEndsAt) return `Claim window: from ${format(offer.claimStartsAt!)}, no end`;
  if (!offer.claimStartsAt) return `Claim window: until ${format(offer.claimEndsAt)}`;
  return `Claim window: ${format(offer.claimStartsAt)} – ${format(offer.claimEndsAt)}`;
}
/**
 * One atomic reward-mode transition. Every mode-specific field is set from the target mode's defaults, so no exclusive-only
 * state (claimant binding, product scope, hidden product IDs, disabled discount) survives a return to Discount, and nothing is
 * read from a stale render. Common fields (title, description, points, dates, limits, validity) are kept.
 */
function withRewardMode(current: Form, rewardMode: Form["rewardMode"]): Form {
  if (rewardMode === current.rewardMode) return current;
  if (rewardMode === "EXCLUSIVE_PRODUCT_ACCESS") return { ...current, rewardMode, isActive: false, eligibilityMode: "CLAIMANT_ONLY", appliesTo: "SPECIFIC_PRODUCTS", productIds: [], exclusiveTagId: "", discountEnabled: false };
  return { ...current, rewardMode: "DISCOUNT", isActive: false, eligibilityMode: current.legacyClaimant && !current.confirmPublic ? "CLAIMANT_ONLY" : "ANYONE_WITH_CODE", appliesTo: "ALL_PRODUCTS", productIds: [], exclusiveTagId: "", discountEnabled: true, discountType: current.discountType === "PERCENTAGE" ? "PERCENTAGE" : "FIXED_AMOUNT" };
}
const EXCLUSIVE_STATUS_TEXT = {
  CONFIGURED: "Ready: the product is secured to the selected Customer Tag in Commerce7.",
  MULTI_TAG_UNVERIFIED: "This product is secured to several Customer Tags. Whether a customer holding only the granted tag can buy it has not been verified in Commerce7, so new claims are paused and the reward cannot be activated.",
  TAG_REMOVED: "The selected Customer Tag no longer secures this product in Commerce7. Choose a current tag, sync products, then re-save this reward.",
  SECURITY_CHANGED: "Product security changed in Commerce7. Secure it to a Customer Tag, sync products, then re-save this reward.",
  PRODUCT_UNAVAILABLE: "The exclusive product is no longer synchronized and available. Sync products, then re-save this reward.",
  NOT_CONFIGURED: "Choose a product secured to a Customer Tag in Commerce7 and the tag SQRATCH should grant.",
} as const;
const ACCESS_STATE_TEXT: Record<AccessState, string> = {
  ACCESS_GRANTED: "Access granted: the customer holds the Customer Tag in Commerce7.", ALREADY_ELIGIBLE: "Closed under an earlier rule: the customer already held the tag, so the points were returned. Claims are now always charged.",
  WAITING_FOR_CUSTOMER: "Waiting for a Commerce7 customer with the claimant's verified email.", CONFIRMATION_PENDING: "Commerce7 accepted the grant; waiting for it to confirm the tag.",
  PROCESSING: "Being processed.", MANUAL_REVIEW: "Store review needed. Check the customer's tags in Commerce7, then use Check provider result. SQRATCH never sends a second grant after an unclear result.", FAILED: "Closed without access. Any points were returned.",
};
const MEMBERSHIP_GUIDANCE_TEXT = {
  NOT_SQRATCH_OWNED: "The customer already had this tag before the claim. It is not SQRATCH's; do not remove it on account of this reward.",
  OWNERSHIP_UNVERIFIED: "The tag is present, but SQRATCH cannot prove it created it (its request had an unclear result). Treat it as the store's.",
  SHARED_WITH_OTHER_REWARDS: "SQRATCH granted this tag, and another active SQRATCH reward also relies on it for this customer.",
  SQRATCH_GRANTED: "SQRATCH granted this tag.",
} as const;
const TAG_REASON_TEXT = { NOT_FOUND: "no longer exists in Commerce7", NOT_MANUAL: "not a Manual tag", NOT_CUSTOMER: "not a Customer tag" } as const;
function cents(value: string) { return /^\d+(\.\d{1,2})?$/.test(value) ? Number(value.split(".")[0]) * 100 + Number((value.split(".")[1] ?? "").padEnd(2, "0")) : NaN; }
function localDate(value: string | null) { return value ? toLocalDateTimeInput(new Date(value)) : ""; }
/** Mirrors the server's default offers page size and maximum `offersLimit` (see `parseCommerce7OfferQuery`). */
export const COMMERCE7_OFFERS_DEFAULT_PAGE = 50;
export const COMMERCE7_OFFERS_MAX_LIMIT = 100;
/**
 * Path for the workspace reload. Offers already on screen beyond the first page ("Load more") are re-read in one request,
 * so a refresh keeps the position instead of collapsing back to page one. The window is capped at the server maximum; with
 * nothing beyond the first page loaded, the default first page is requested. Offers are newest first, so a deleted offer
 * simply drops out of the window and no cursor can go stale.
 */
export function offersRefreshPath(loadedOfferCount: number): string {
  const count = Math.min(loadedOfferCount, COMMERCE7_OFFERS_MAX_LIMIT);
  return count > COMMERCE7_OFFERS_DEFAULT_PAGE
    ? `/api/brand/rewards/commerce7?offersLimit=${count}`
    : "/api/brand/rewards/commerce7";
}
export function Commerce7BrandRewardsPanel() {
  const brandFetch = useBrandFetch();
  const running = useRef(false); const formRef = useRef<HTMLFormElement>(null); const [howOpen, setHowOpen] = useState<boolean | null>(null);
  const loadSequence = useRef(0);
  const [productSearch, setProductSearch] = useState("");
  const [data, setData] = useState<Commerce7BrandRewardData | null>(null);
  const [form, setForm] = useState<Form>(newRewardForm); const [editing, setEditing] = useState<string | null>(null);
  // Last loaded/saved form values; the form is dirty when it differs from them.
  const [savedForm, setSavedForm] = useState<Form>(() => form);
  useUnsavedChanges(snapshotOf(form) !== snapshotOf(savedForm));
  const [error, setError] = useState<string | null>(null); const [message, setMessage] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [tagOptions, setTagOptions] = useState<TagOptions | null>(null); const [tagFailure, setTagFailure] = useState<{ productId: string; message: string } | null>(null); const tagSequence = useRef(0);
  // Customer Tag titles securing an offer's exclusive product, read live on request (read-only; titles only, never UUIDs).
  const [offerTags, setOfferTags] = useState<Record<string, { loading?: boolean; error?: string; tags?: { title: string; current: boolean }[] }>>({});
  // Claims list: the first page arrives with the workspace; other filters and further pages come from the claims endpoint.
  // The claim status filter lives in the URL (alongside ?provider=), so it survives refresh.
  const [urlFilters, setUrlFilters] = useUrlFilters({ claimStatus: "ALL" });
  const claimFilter = CLAIM_FILTERS.some(([value]) => value === urlFilters.claimStatus) ? urlFilters.claimStatus : "ALL";
  const setClaimFilter = (filter: string) => setUrlFilters({ claimStatus: filter });
  const { guard, dialog: discardDialog } = useDiscardGuard();
  const [claimView, setClaimView] = useState<{ filter: string; items: Claim[]; nextCursor: string | null } | null>(null);
  const [offersBusy, setOffersBusy] = useState(false);
  const [claimBusy, setClaimBusy] = useState(false); const claimSequence = useRef(0);
  async function fetchClaims(filter: string, cursor: string | null, append: boolean) {
    const sequence = ++claimSequence.current; setClaimBusy(true);
    try {
      const params = new URLSearchParams({ status: filter }); if (cursor) params.set("cursor", cursor);
      const value = await fetchJson<{ claims: Claim[]; claimsPage: ClaimsPage }>(`/api/brand/rewards/commerce7/claims?${params}`);
      if (sequence !== claimSequence.current) return;
      setClaimView((current) => { const base = append ? (current?.filter === filter ? current.items : filter === "ALL" ? data?.claims ?? [] : []) : []; return { filter, items: [...base, ...value.claims.filter((claim) => !base.some((known) => known.id === claim.id))], nextCursor: value.claimsPage.nextCursor }; });
    } catch (e) { if (sequence === claimSequence.current) setError(getErrorMessage(e, "Could not load claims.")); }
    finally { if (sequence === claimSequence.current) setClaimBusy(false); }
  }
  function changeClaimFilter(filter: string) { setClaimFilter(filter); setClaimView(null); if (filter === "ALL") { claimSequence.current++; setClaimBusy(false); } else void fetchClaims(filter, null, false); }
  // Older offers: the next page is appended to the loaded list (offers page independently of claims and the catalog).
  async function loadMoreOffers() {
    const cursor = data?.offersPage?.nextCursor; if (!cursor || offersBusy) return;
    setOffersBusy(true);
    try {
      const more = await fetchJson<Pick<Commerce7BrandRewardData, "offers" | "offersPage" | "referencedProducts">>(`/api/brand/rewards/commerce7?offersCursor=${encodeURIComponent(cursor)}`);
      setData((current) => current ? { ...current, offers: [...current.offers, ...more.offers.filter((offer) => !current.offers.some((known) => known.id === offer.id))], offersPage: more.offersPage, referencedProducts: [...(current.referencedProducts ?? []), ...(more.referencedProducts ?? []).filter((row) => !(current.referencedProducts ?? []).some((known) => known.externalId === row.externalId))] } : current);
    } catch (e) { setError(getErrorMessage(e, "Could not load more offers.")); }
    finally { setOffersBusy(false); }
  }
  async function load() { const sequence = ++loadSequence.current; try { const value = await fetchJson<Commerce7BrandRewardData>(offersRefreshPath(data?.offers.length ?? 0)); if (sequence === loadSequence.current) { setData(value); setClaimView(null); if (claimFilter !== "ALL") void fetchClaims(claimFilter, null, false); } } catch (e) { if (sequence === loadSequence.current) setError(getErrorMessage(e, "Could not load Commerce7 rewards.")); } }
  // Product picker: the first page arrives with the workspace; searching and "Load more" read the catalog endpoint.
  type PickerProduct = { externalId: string; title: string; tagCount?: number };
  const [pickerPage, setPickerPage] = useState<{ mode: string; q: string; items: PickerProduct[]; nextCursor: string | null } | null>(null);
  const [pickerExtra, setPickerExtra] = useState<{ mode: string; items: PickerProduct[]; nextCursor: string | null } | null>(null);
  const [pickerLoading, setPickerLoading] = useState(false); const pickerSequence = useRef(0);
  // Titles of products chosen from any page, so a selected product keeps its name when the list changes.
  const [chosenTitles, setChosenTitles] = useState<Record<string, string>>({});
  async function fetchPicker(mode: string, q: string, cursor: string | null, append: boolean) {
    const sequence = ++pickerSequence.current; setPickerLoading(true);
    try {
      const params = new URLSearchParams({ mode }); if (q) params.set("q", q); if (cursor) params.set("cursor", cursor);
      const value = await fetchJson<{ products: PickerProduct[]; nextCursor: string | null }>(`/api/brand/rewards/commerce7/products?${params}`);
      if (sequence !== pickerSequence.current) return;
      const merge = (base: PickerProduct[]) => [...base, ...value.products.filter((product) => !base.some((known) => known.externalId === product.externalId))];
      if (q) setPickerPage((current) => ({ mode, q, items: append && current?.mode === mode && current.q === q ? merge(current.items) : value.products, nextCursor: value.nextCursor }));
      else setPickerExtra((current) => ({ mode, items: append && current?.mode === mode ? merge(current.items) : value.products, nextCursor: value.nextCursor }));
    } catch (e) { if (sequence === pickerSequence.current) setError(getErrorMessage(e, "Could not load products.")); }
    finally { if (sequence === pickerSequence.current) setPickerLoading(false); }
  }
  const invalidateLoad = useCallback(() => { loadSequence.current++; }, []);
  useEffect(() => { void load(); return invalidateLoad; }, [invalidateLoad]);
  // The server owns which coupon branches may go live. Until it says so, anything unverified stays draft-only.
  const support = data?.readiness.couponContract ?? commerce7CouponSupport();
  // A server payload without the discount matrix predates percentage gating: fail closed.
  const percentageLive = support.discount?.PERCENTAGE === true;
  // Recomputed from the CURRENT form on every change and render, so switching eligibility, discount, mode or scope updates
  // Active at once: an option that cannot go live turns Active off; making it live again re-enables the checkbox.
  const couponBlockers = (value: Form) => commerce7CouponBlockers(value, support);
  const field = (key: keyof Form, value: string | boolean | string[]) => setForm((current) => {
    const next = { ...current, [key]: value, ...(key === "appliesTo" && value === "ALL_PRODUCTS" ? { productIds: [] } : {}) } as Form;
    const affectsLive = key === "eligibilityMode" || key === "appliesTo" || key === "discountType" || key === "discountEnabled";
    return affectsLive && couponBlockers(next).length ? { ...next, isActive: false } : next;
  });
  async function action(work: () => Promise<unknown>, success: string) { if (running.current) return; running.current = true; setBusy(true); setError(null); setMessage(null); try { await work(); setMessage(success); await load(); } catch (e) { setError(getErrorMessage(e, "Reward action failed.")); } finally { running.current = false; setBusy(false); } }
  async function save() {
    await action(async () => {
      if (form.appliesTo === "SPECIFIC_PRODUCTS" && !form.productIds.length) throw new Error("Select at least one product.");
      if (form.rewardMode === "EXCLUSIVE_PRODUCT_ACCESS" && !form.exclusiveTagId) throw new Error(form.productIds.length && !tagsLoaded ? "Wait for this product's Customer Tags to load, then choose one." : "Choose which Customer Tag SQRATCH should grant.");
      if (form.rewardMode === "EXCLUSIVE_PRODUCT_ACCESS" && !selectedTag) throw new Error("Choose a valid Customer Tag for this product.");
      if (form.rewardMode === "DISCOUNT" && form.legacyClaimant && !form.confirmPublic) throw new Error("This reward was saved as Claiming customer only. Tick “Change to Anyone with the code” to save it, or cancel the edit.");
      const windowError = claimWindowError(form.starts, form.ends);
      if (windowError) throw new Error(windowError);
      // NaN serializes to null, which would silently drop a minimum or defer a bad amount to the server. Reject it here.
      const amountCents = form.discountEnabled && form.discountType === "FIXED_AMOUNT" ? cents(form.amount) : null;
      const minimumCents = form.discountEnabled && form.minimum ? cents(form.minimum) : null;
      if (Number.isNaN(amountCents)) throw new Error("Enter the amount in dollars with at most two decimals.");
      if (Number.isNaN(minimumCents)) throw new Error("Enter the minimum subtotal in dollars with at most two decimals.");
      const body = { appliesTo: form.appliesTo, eligibilityMode: form.rewardMode === "DISCOUNT" ? "ANYONE_WITH_CODE" : "CLAIMANT_ONLY", ...(form.rewardMode === "DISCOUNT" && form.legacyClaimant && form.confirmPublic ? { confirmPublicEligibility: true } : {}), provider: "COMMERCE7", title: form.title, description: form.description, isActive: form.isActive, rewardMode: form.rewardMode, pointsCost: Number(form.pointsCost), discountType: form.discountType, discountEnabled: form.discountEnabled, discountAmountCents: amountCents, discountPercentageBasisPoints: form.discountEnabled && form.discountType === "PERCENTAGE" ? Number(form.percent) * 100 : null, minimumSubtotalCents: minimumCents, maxTotalRedemptions: Number(form.maxTotal), maxRedemptionsPerUser: Number(form.maxUser), codeValidDays: Number(form.validDays), claimStartsAt: claimWindowIso(form.starts), claimEndsAt: claimWindowIso(form.ends), productIds: form.appliesTo === "ALL_PRODUCTS" ? [] : form.productIds, ...(form.rewardMode === "EXCLUSIVE_PRODUCT_ACCESS" ? { exclusiveTagId: form.exclusiveTagId } : {}) };
      await brandFetch(`/api/brand/rewards/offers${editing ? `/${editing}` : ""}`, { method: editing ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const fresh = newRewardForm(); setEditing(null); setForm(fresh); setSavedForm(fresh);
    }, "Commerce7 reward saved.");
  }
  async function showOfferTags(offer: Offer) {
    const productId = offer.products[0]?.externalProductId; if (!productId) return;
    setOfferTags((current) => ({ ...current, [offer.id]: { loading: true } }));
    try {
      const value = await fetchJson<Omit<TagOptions, "productId">>(`/api/brand/rewards/commerce7/exclusive-tags?${new URLSearchParams({ productId, offerId: offer.id })}`);
      setOfferTags((current) => ({ ...current, [offer.id]: { tags: value.tags.map((tag) => ({ title: tag.title ?? "Unnamed tag", current: tag.current })) } }));
    } catch (e) { setOfferTags((current) => ({ ...current, [offer.id]: { error: getErrorMessage(e, "Could not load this product's Customer Tags.") } })); }
  }
  function edit(offer: Offer) { if (running.current) return; setProductSearch(""); setEditing(offer.id); const next: Form = { appliesTo: offer.appliesTo ?? (offer.products.length ? "SPECIFIC_PRODUCTS" : "ALL_PRODUCTS"), eligibilityMode: offer.rewardMode === "EXCLUSIVE_PRODUCT_ACCESS" ? "CLAIMANT_ONLY" : offer.commerce7Config.eligibilityMode ?? "CLAIMANT_ONLY", discountEnabled: offer.commerce7Config.discountEnabled ?? true, title: offer.title, description: offer.description ?? "", isActive: offer.isActive, rewardMode: offer.rewardMode, pointsCost: String(offer.pointsCost), discountType: offer.discountType, amount: ((offer.discountAmountCents ?? 0) / 100).toFixed(2), percent: String((offer.discountPercentageBasisPoints ?? 1500) / 100), minimum: offer.minimumSubtotalCents ? (offer.minimumSubtotalCents / 100).toFixed(2) : "", maxTotal: String(offer.maxTotalRedemptions), maxUser: String(offer.maxRedemptionsPerUser), validDays: String(offer.codeValidDays), starts: localDate(offer.claimStartsAt), ends: localDate(offer.claimEndsAt), productIds: offer.products.map((p) => p.externalProductId), exclusiveTagId: "", legacyClaimant: offer.rewardMode === "DISCOUNT" && (offer.commerce7Config.eligibilityMode ?? "CLAIMANT_ONLY") === "CLAIMANT_ONLY", confirmPublic: false }; setForm(next); setSavedForm(next); }
  // Exclusive access only offers products the server verified are secured to exactly one Customer Tag; security data never reaches the browser.
  const exclusive = form.rewardMode === "EXCLUSIVE_PRODUCT_ACCESS";
  const pickerMode = exclusive ? "exclusive" : "all"; const searchText = productSearch.trim();
  const payloadProducts: PickerProduct[] = exclusive ? data?.exclusiveProducts ?? [] : data?.products ?? [];
  const searched = pickerPage?.mode === pickerMode && pickerPage.q === searchText ? pickerPage : null;
  const extra = !searchText && pickerExtra?.mode === pickerMode ? pickerExtra : null;
  const pickerProducts: PickerProduct[] = searched ? searched.items : extra ? [...payloadProducts, ...extra.items.filter((product) => !payloadProducts.some((known) => known.externalId === product.externalId))] : payloadProducts;
  // The next page of whatever is showing: a search's own cursor, else the catalog cursor the workspace or a later page returned.
  const pickerNext = searched ? searched.nextCursor : searchText ? null : extra ? extra.nextCursor : (exclusive ? data?.productsPage?.exclusiveNextCursor : data?.productsPage?.nextCursor) ?? null;
  const exclusiveProductId = exclusive ? form.productIds[0] ?? null : null;
  // Searching asks the server (debounced) so a product outside the loaded page can still be found; the loaded list filters at once.
  useEffect(() => {
    pickerSequence.current++; setPickerLoading(false); setPickerPage(null);
    if (!searchText) return;
    const handle = setTimeout(() => { void fetchPicker(pickerMode, searchText, null, false); }, 300);
    return () => clearTimeout(handle);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchText, pickerMode]);
  // The chosen product's Customer Tags, resolved live by the server. A later product choice wins over a late response.
  useEffect(() => {
    const sequence = ++tagSequence.current; setTagOptions(null); setTagFailure(null);
    if (!exclusiveProductId) return;
    const query = new URLSearchParams({ productId: exclusiveProductId }); if (editing) query.set("offerId", editing);
    fetchJson<Omit<TagOptions, "productId">>(`/api/brand/rewards/commerce7/exclusive-tags?${query}`).then((value) => {
      if (sequence !== tagSequence.current) return;
      setTagOptions({ ...value, productId: exclusiveProductId });
      // A single-tag product (or an edited offer's current tag) is preselected; several tags always need an explicit choice.
      const preselect = (current: Form) => current.productIds[0] === exclusiveProductId && !current.exclusiveTagId && value.preselectedTagId ? { ...current, exclusiveTagId: value.preselectedTagId } : current;
      setForm(preselect); setSavedForm(preselect);
    }).catch((e) => { if (sequence === tagSequence.current) setTagFailure({ productId: exclusiveProductId, message: getErrorMessage(e, "Could not load this product's Customer Tags.") }); });
  }, [exclusiveProductId, editing]);
  // Both results are keyed to the product they were requested for, so a switch never shows another product's tags or error.
  const tagsLoaded = tagOptions?.productId === exclusiveProductId ? tagOptions : null;
  const tagError = tagFailure?.productId === exclusiveProductId ? tagFailure.message : null;
  const selectedTag = tagsLoaded?.tags.find((tag) => tag.id === form.exclusiveTagId && tag.selectable) ?? null;
  const multiTagBlocked = !!tagsLoaded && tagsLoaded.tagCount > 1 && !tagsLoaded.multiTagAccessVerified;
  // Everything that keeps THIS form from going live, in display order; shown beside Active and enforced again by the server.
  const activeBlockers: Commerce7ActivationBlocker[] = [...(exclusive && !selectedTag ? ["EXCLUSIVE_SELECTION_INCOMPLETE" as const] : []), ...(exclusive && multiTagBlocked ? ["MULTI_TAG_UNVERIFIED" as const] : []), ...couponBlockers(form)];
  const securityUnknown = data?.exclusiveDiagnostics?.securityUnknownCount ?? 0;
  // Removing a chip unselects that product. In Exclusive mode it is the only product, so its tag and Active go with it.
  const removeProduct = (id: string) => exclusive ? setForm((current) => ({ ...current, productIds: current.productIds.filter((selected) => selected !== id), exclusiveTagId: "", isActive: false })) : field("productIds", form.productIds.filter((selected) => selected !== id));
  const connected = data?.providers.COMMERCE7 ?? true;
  const viewing = claimView?.filter === claimFilter ? claimView : null;
  const claimsShown: Claim[] = viewing ? viewing.items : claimFilter === "ALL" ? data?.claims ?? [] : [];
  // Editing an offer from the list brings the form into view.
  useEffect(() => { if (editing) formRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }); }, [editing]);
  const claimsNext = viewing ? viewing.nextCursor : claimFilter === "ALL" ? data?.claimsPage?.nextCursor ?? null : null;
  if (!data) return <p role="status">{error ?? "Loading Commerce7 rewards…"}</p>;
  return <div className="space-y-6">{discardDialog}
    <div><h2 className="text-2xl font-semibold">Commerce7 rewards</h2><p className="mt-2 text-sm text-muted-foreground">{data.connection?.displayName ?? "Connect Commerce7 to get started"} · {data.connection?.currencyCode ?? "Currency needs sync"}</p></div>
    {error && <p role="alert" className="text-destructive">{error}</p>}{message && <p role="status">{message}</p>}
    {!connected && <p role="note" className="rounded-xl border p-4 text-sm">Commerce7 is not connected, so rewards cannot be created, edited or enabled. Offers and claims below are read-only history; an offer can still be disabled.</p>}
    <section className="space-y-3"><h2 className="text-lg font-medium">Offers</h2>{!data.offers.length && <p>No Commerce7 rewards yet.</p>}{data.offers.map((offer) => { const blockers = offer.eligibility?.blockers ?? []; const eligibilityBadge = offer.eligibility ? (offer.isActive ? ELIGIBILITY_BADGE[offer.eligibility.state] : blockers.length ? CANNOT_ENABLE_BADGE : null) : null; const otherTags = offer.rewardMode === "EXCLUSIVE_PRODUCT_ACCESS" ? Math.max(0, (offer.exclusiveTagCount ?? 0) - 1) : 0; const tagList = offerTags[offer.id]; return <div key={offer.id} className="rounded-xl border bg-card/80 p-4 dark:bg-transparent flex flex-wrap justify-between gap-3"><div className="min-w-0 flex-1 space-y-1 break-words"><div className="flex flex-wrap items-center gap-2"><h3 className="font-medium">{offer.title}</h3><span className={`rounded-full border px-3 py-1 text-xs ${offer.isActive ? STATUS_BADGE.active : STATUS_BADGE.inactive}`}>{offer.isActive ? "Enabled" : "Off"}</span>{eligibilityBadge && <span className={`rounded-full border px-3 py-1 text-xs ${eligibilityBadge.className}`}>{eligibilityBadge.label}</span>}</div><p className="text-sm">{offer.pointsCost} points · {offer.totalClaims}/{offer.maxTotalRedemptions} reserved or issued · {offer.issuedCount} issued</p><p className="text-sm">{Math.max(0, offer.maxTotalRedemptions - offer.totalClaims)} claims remaining · up to {offer.maxRedemptionsPerUser} per user</p><p className="text-sm">{offer.commerce7Config.discountEnabled === false ? "Access only" : offer.discountType === "PERCENTAGE" ? `${(offer.discountPercentageBasisPoints ?? 0) / 100}% off` : `${formatRewardMoney(offer.discountAmountCents, offer.currencyCode)} off`}</p><p className="text-sm">{claimWindowText(offer)}{offer.commerce7Config.discountEnabled === false ? "" : ` · coupon valid ${offer.codeValidDays} day${offer.codeValidDays === 1 ? "" : "s"} after claim`}</p>{blockers.length > 0 && <div id={`offer-${offer.id}-blockers`} role="note" className={BLOCKER_BOX}><p className="font-medium">{offer.isActive ? "New claims are paused. The reward stays enabled; existing claims, issued coupons and granted access are unchanged." : "Enable is unavailable until:"}</p><ul className="mt-1 list-disc space-y-1 pl-5">{blockers.map((blocker) => <li key={blocker}>{COMMERCE7_ACTIVATION_BLOCKER_TEXT[blocker]}</li>)}</ul></div>}{offer.products.length > 0 && <p className="text-sm">Products: {offer.products.map((product) => data.referencedProducts?.find((row) => row.externalId === product.externalProductId)?.title ?? data.products.find((row) => row.externalId === product.externalProductId)?.title ?? "Unavailable product").join(", ")}</p>}<p className="text-sm">{offer.rewardMode === "EXCLUSIVE_PRODUCT_ACCESS" ? `Exclusive Commerce7 storefront access${offer.commerce7Config.exclusiveTagTitle ? ` · grants Customer Tag “${offer.commerce7Config.exclusiveTagTitle}”` : ""}.${blockers.length ? "" : ` ${EXCLUSIVE_STATUS_TEXT[offer.exclusiveAccessStatus ?? "NOT_CONFIGURED"]}`}` : offer.commerce7Config.eligibilityMode === "ANYONE_WITH_CODE" ? "Anyone with the code · single use" : "Claiming customer only (no longer offered for discounts; edit to change) · Customer tag assignment required for each claim."}</p>{offer.rewardMode === "EXCLUSIVE_PRODUCT_ACCESS" && (offer.exclusiveSharedProductCount ?? 0) > 0 && <p className="text-sm">This tag also secures {offer.exclusiveSharedProductCount} other synchronized product{offer.exclusiveSharedProductCount === 1 ? "" : "s"}; granting it may unlock them too.</p>}{otherTags > 0 && <div role="note" className={BLOCKER_BOX}><p><span className="font-medium">Other Customer Tags also grant access.</span> This product is secured to {offer.exclusiveTagCount} Customer Tags in Commerce7. Customers holding any of the {otherTags} other tag{otherTags === 1 ? "" : "s"} can buy it independently of this reward; SQRATCH grants only its chosen tag and never changes the others.</p>{tagList?.tags ? <p className="mt-1">Customer Tags securing this product: {tagList.tags.map((tag) => tag.current ? `${tag.title} (granted by this reward)` : tag.title).join(", ")}</p> : <Button type="button" variant="outline" className="mt-2" disabled={busy || tagList?.loading === true} onClick={() => void showOfferTags(offer)}>{tagList?.loading ? "Loading Customer Tags…" : "Show Customer Tags"}</Button>}{tagList?.error && <p className="mt-1 text-destructive" role="alert">{tagList.error}</p>}</div>}</div><div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy || !connected || !(offer.editable ?? offer._count.redemptions === 0)} onClick={() => guard(() => edit(offer))}>Edit</Button><Button variant="outline" aria-describedby={!offer.isActive && blockers.length ? `offer-${offer.id}-blockers` : undefined} disabled={busy || (!offer.isActive && (blockers.length > 0 || !connected))} onClick={() => void action(() => brandFetch(`/api/brand/rewards/offers/${offer.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: offer.isActive ? "DISABLE" : "ENABLE" }) }), offer.isActive ? "Offer disabled. Existing claims retain their terms." : "Offer enabled. Existing claims and issued coupons are unchanged.")}>{offer.isActive ? "Disable" : "Enable"}</Button></div></div>; })}{data.offersPage && <p className="text-sm" role="status">Showing {data.offers.length} of {data.offersPage.totalCount} offers, newest first.</p>}{data.offersPage?.nextCursor && <Button variant="outline" disabled={offersBusy} onClick={() => void loadMoreOffers()}>{offersBusy ? "Loading offers…" : "Load more offers"}</Button>}</section>
    <section className="space-y-3"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-medium">Claims and provider setup</h2><div className="flex flex-wrap items-center gap-2"><label className="flex items-center gap-2 text-xs font-medium text-copy-70"><span>Show</span><span className="relative block"><select aria-label="Claim filter" className="block h-9 appearance-none rounded-lg border border-edge/15 bg-inset/20 pl-3 pr-9 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" value={claimFilter} onChange={(e) => changeClaimFilter(e.target.value)}>{CLAIM_FILTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-copy-55" /></span></label><Button variant="outline" disabled={busy} onClick={() => void load()}>Refresh</Button></div></div>{data.claimsPage && <p className="text-sm" role="status">{data.claimsPage.needsActionCount} need action · {data.claimsPage.totalCount} total. Claims needing action are listed first.</p>}{!claimsShown.length && !claimBusy && <p>{claimFilter === "ALL" ? "No claims yet." : "No claims match this filter."}</p>}{claimsShown.map((claim) => <div key={claim.id} className="rounded-xl border bg-card/80 p-4 dark:bg-transparent space-y-2 text-sm break-words"><p className="font-medium">{claim.title} · {claim.status} · {claim.provisioningState.replaceAll("_", " ")}</p>{claim.rewardMode === "EXCLUSIVE_PRODUCT_ACCESS" && claim.accessState && <p>{ACCESS_STATE_TEXT[claim.accessState]}</p>}{claim.membershipGuidance && <p>{MEMBERSHIP_GUIDANCE_TEXT[claim.membershipGuidance]} SQRATCH never removes Customer Tags. Commerce7 removes every copy of a tag from a customer at once, so check Club, allocation and other uses before removing it in Commerce7.</p>}{claim.rewardMode !== "EXCLUSIVE_PRODUCT_ACCESS" && claim.provisioningState === "AWAITING_ELIGIBILITY" && <p>In Commerce7 CRM, open customer {claim.providerCustomerId} and add the manual tag {claim.tagTitle} ({claim.providerTagId}). Confirm the customer uses the claimant’s verified email. Apply this tag only to that customer, then check again.</p>}{claim.message && <p>{claim.message}</p>}{claim.canRevoke && <p>Revoking removes this coupon. Issued claim capacity stays consumed; points require a separately reviewed adjustment.</p>}{claim.ownerActive && <p>Worker ownership is held. Follow the operator recovery procedure if the worker stopped.</p>}{claim.canonicalOrderId && <p>{claim.status === "USED" ? "Coupon used. " : ""}Purchase linked to SQRATCH order {claim.canonicalOrderId}. Financial and refund totals remain in Orders.</p>}{!claim.canonicalOrderId && claim.diagnostic && PURCHASE_CHECK_TEXT[claim.diagnostic] && <p>Purchase check: {PURCHASE_CHECK_TEXT[claim.diagnostic]}{claim.purchaseCheckedAt ? ` Last checked ${new Date(claim.purchaseCheckedAt).toLocaleString()}.` : ""}</p>}<div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy || !connected || claim.ownerActive || claim.status !== "POINTS_DEBITED"} onClick={() => void action(() => brandFetch(`/api/brand/rewards/commerce7/claims/${claim.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "RETRY" }) }), "Claim checked.")}>Check provider result</Button>{claim.canRevoke && <ConfirmDestructive title={`Revoke the coupon for "${claim.title}"?`} description="The customer can no longer use this Commerce7 coupon. Issued claim capacity is retained and points are not automatically refunded. This cannot be undone." confirmLabel="Revoke coupon" onConfirm={() => action(() => brandFetch(`/api/brand/rewards/commerce7/claims/${claim.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "REVOKE" }) }), "Coupon revoked. Issued claim capacity is retained; points are not automatically refunded.")} trigger={<Button variant="outline" disabled={busy || !connected}>Revoke coupon</Button>} />}</div></div>)}{claimBusy && <p role="status" className="flex items-center gap-2 text-sm"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Loading claims…</p>}{claimsNext && <Button variant="outline" disabled={claimBusy} onClick={() => void fetchClaims(claimFilter, claimsNext, true)}>Load more claims</Button>}</section>
    <Collapsible open={howOpen ?? data.offers.length === 0} onOpenChange={setHowOpen} className="rounded-lg border border-edge/10 bg-inset/10">
      <CollapsibleTrigger className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm"><span><span className="font-medium">How Commerce7 rewards work</span><span className="text-muted-foreground"> · single-use codes or member wine access</span></span><span className="text-xs text-muted-foreground">{(howOpen ?? data.offers.length === 0) ? "Hide" : "Show"}</span></CollapsibleTrigger>
      <CollapsibleContent>{(howOpen ?? data.offers.length === 0) ? <div className="space-y-2 border-t border-edge/10 p-4 text-sm"><p>For standard Commerce7 discount rewards, no Commerce7 coupon needs to be created manually. Configure the reward here. SQRATCH creates the claim’s single-use native Commerce7 coupon when points are redeemed.</p><p>Anyone with the code: fully automatic. A unique, single-use coupon with no Commerce7 account matching, Customer tag or CRM setup.</p><p>Discount rewards are always Anyone with the code. To reward one specific member, use Exclusive wine access.</p><p>Coupon: Full is required. Exclusive wine access also needs Tag: Full and Customer: Read. Product: Read and Order: Read support catalog validation and purchase reconciliation.</p>{!data.readiness.backendConfigured && <p className="text-destructive">Commerce7 backend credentials are missing. Rewards cannot be issued.</p>}<p>Selected products: the coupon is limited to the exact synchronized products you choose.</p><p>Exclusive wine access grants Commerce7 storefront access: when a member claims it, SQRATCH adds one existing Manual Customer Tag (the one you choose) to the member&apos;s Commerce7 customer with the same verified email. The member then logs in to your Commerce7 store to buy. SQRATCH never changes product security, never creates or deletes tags, and never removes a tag from a customer. Every claim costs the reward&apos;s points, even when the customer can already buy the wine; SQRATCH never adds a tag the customer already holds. Commerce7 product security applies to website purchases; POS and inbound carts are not restricted by a Customer Tag. Claiming does not reserve inventory or purchase wine, and a coupon is not required to buy the secured wine.</p></div> : null}</CollapsibleContent>
    </Collapsible>
    {connected && <form ref={formRef} onSubmit={(event) => { event.preventDefault(); void save(); }} className="rounded-xl border bg-card/80 p-4 dark:bg-transparent space-y-4">
      <h2 className="text-lg font-medium">{editing ? "Edit reward" : "Create reward"}</h2>
      <fieldset disabled={busy} className="space-y-4">
      <div className="grid items-start gap-4 md:grid-cols-2">
        <label className="block space-y-1.5 text-xs font-medium text-copy-70"><span>Title</span><Input required maxLength={120} value={form.title} onChange={(e) => field("title", e.target.value)} className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink" /></label>
        <label className="block space-y-1.5 text-xs font-medium text-copy-70"><span>Reward mode</span><span className="relative block"><select className="block h-9 w-full appearance-none rounded-lg border border-edge/15 bg-inset/20 pl-3 pr-9 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" value={form.rewardMode} onChange={(e) => { const mode = e.target.value === "EXCLUSIVE_PRODUCT_ACCESS" ? "EXCLUSIVE_PRODUCT_ACCESS" : "DISCOUNT"; setProductSearch(""); setForm((current) => withRewardMode(current, mode)); }}><option value="DISCOUNT">Discount</option><option value="EXCLUSIVE_PRODUCT_ACCESS">Exclusive wine access</option></select><ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-copy-55" /></span></label>
        <div className="space-y-1.5"><p className="text-xs font-medium text-copy-70">Eligible customer</p><p className="flex h-9 items-center rounded-lg border border-edge/15 bg-inset/20 px-3 text-sm">{exclusive ? "The claiming member (same verified email in Commerce7)" : "Anyone with the code"}</p></div>
        <label className="block space-y-1.5 text-xs font-medium text-copy-70"><span>Applies to</span><span className="relative block"><select className="block h-9 w-full appearance-none rounded-lg border border-edge/15 bg-inset/20 pl-3 pr-9 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50" disabled={form.rewardMode === "EXCLUSIVE_PRODUCT_ACCESS"} value={form.appliesTo} onChange={(e) => { field("appliesTo", e.target.value); setProductSearch(""); }}><option value="ALL_PRODUCTS">All products</option><option value="SPECIFIC_PRODUCTS">Selected products{support.scope.SPECIFIC_PRODUCTS ? "" : " (draft only)"}</option></select><ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-copy-55" /></span></label>
        <label className="block space-y-1.5 text-xs font-medium text-copy-70"><span>Points cost</span><Input type="number" min={1} step={1} required value={form.pointsCost} onChange={(e) => field("pointsCost", e.target.value)} className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink" /></label>
        {form.rewardMode === "EXCLUSIVE_PRODUCT_ACCESS" && <label className="flex items-center gap-2 pt-6 text-sm"><input type="checkbox" checked={form.discountEnabled} onChange={(e) => field("discountEnabled", e.target.checked)} />Include an optional discount</label>}
        {form.discountEnabled && <label className="block space-y-1.5 text-xs font-medium text-copy-70"><span>Discount</span><span className="relative block"><select className="block h-9 w-full appearance-none rounded-lg border border-edge/15 bg-inset/20 pl-3 pr-9 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" value={form.discountType} onChange={(e) => field("discountType", e.target.value)}><option value="FIXED_AMOUNT">Fixed amount ({data.connection?.currencyCode})</option><option value="PERCENTAGE">Percentage{percentageLive ? "" : " (draft only)"}</option></select><ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-copy-55" /></span></label>}
        {form.discountEnabled && (form.discountType === "FIXED_AMOUNT" ? <label className="block space-y-1.5 text-xs font-medium text-copy-70"><span>Amount ({data.connection?.currencyCode})</span><Input type="number" min="0.01" step="0.01" required value={form.amount} onChange={(e) => field("amount", e.target.value)} className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink" /></label> : <label className="block space-y-1.5 text-xs font-medium text-copy-70"><span>Percentage</span><Input type="number" min={1} max={100} step={1} required value={form.percent} onChange={(e) => field("percent", e.target.value)} className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink" /></label>)}
        {form.discountEnabled && <label className="block space-y-1.5 text-xs font-medium text-copy-70"><span>Minimum subtotal (optional)</span><Input type="number" min="0.01" step="0.01" value={form.minimum} onChange={(e) => field("minimum", e.target.value)} className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink" /></label>}
        <label className="block space-y-1.5 text-xs font-medium text-copy-70"><span>Total claim limit</span><Input type="number" min={1} max={form.rewardMode === "EXCLUSIVE_PRODUCT_ACCESS" ? 25 : 1000} required value={form.maxTotal} onChange={(e) => field("maxTotal", e.target.value)} className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink" /></label>
        <label className="block space-y-1.5 text-xs font-medium text-copy-70"><span>Claims per user</span><Input type="number" min={1} required value={form.maxUser} onChange={(e) => field("maxUser", e.target.value)} className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink" /></label>
        <label className="block space-y-1.5 text-xs font-medium text-copy-70"><span>Claim starts (local time)</span><Input type="datetime-local" value={form.starts} onChange={(e) => field("starts", e.target.value)} className="block h-9 rounded-lg border-edge/15 bg-inset/20 text-ink" /></label>
        <label className="block space-y-1.5 text-xs font-medium text-copy-70"><span>Claim ends (local time)</span><Input type="datetime-local" value={form.ends} onChange={(e) => field("ends", e.target.value)} className="block h-9 rounded-lg border-edge/15 bg-inset/20 text-ink" /></label>
        <p className="text-xs text-muted-foreground md:col-span-2">New rewards open now and close 30 days later by default. Clear a date to leave that side of the claim window open. The claim window controls when members can claim; coupon validity below controls how long each issued coupon works.</p>
        <label className="block space-y-1.5 text-xs font-medium text-copy-70"><span>Coupon validity after claim (days)</span><Input type="number" min={1} max={365} required value={form.validDays} onChange={(e) => field("validDays", e.target.value)} className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink" /></label>
        </div>
      <label className="block">Description<Textarea maxLength={2000} value={form.description} onChange={(e) => field("description", e.target.value)} /></label>
      {exclusive ? <p className="text-sm">Each claim adds the Customer Tag you choose below to the member&apos;s matching Commerce7 customer automatically; no CRM step is needed.</p> : <p className="text-sm">Anyone with this coupon can redeem it once. No matching Commerce7 email or CRM tag setup is required.</p>}
      {!exclusive && form.legacyClaimant && <div className={BLOCKER_BOX} role="note"><p>This reward was saved as Claiming customer only, which is no longer offered for discounts. Its saved record stays restricted until you change it here.</p><label className="mt-2 flex gap-2"><input type="checkbox" checked={form.confirmPublic} onChange={(e) => setForm((current) => ({ ...current, confirmPublic: e.target.checked, eligibilityMode: e.target.checked ? "ANYONE_WITH_CODE" : "CLAIMANT_ONLY", isActive: e.target.checked ? current.isActive : false }))} />Change to Anyone with the code: anyone holding one of its codes can redeem it</label></div>}
      {form.appliesTo === "SPECIFIC_PRODUCTS" && <div className="rounded-2xl border p-4 space-y-3">
        <div className="flex items-center justify-between gap-3"><h3 className="font-medium">Selected products ({form.productIds.length})</h3><Button type="button" variant="outline" onClick={() => field("productIds", [])}>Clear selection</Button></div>
        <Input aria-label="Search products" placeholder="Search products" value={productSearch} onChange={(e) => setProductSearch(e.target.value)} />
        {form.productIds.length > 0 && <ul aria-label="Selected products" className="flex flex-wrap gap-2">{form.productIds.map((id) => { const title = chosenTitles[id] ?? pickerProducts.find((product) => product.externalId === id)?.title ?? data.referencedProducts?.find((product) => product.externalId === id)?.title ?? data.products.find((product) => product.externalId === id)?.title ?? "Unavailable product"; return <li key={id} className="inline-flex max-w-full items-center gap-1 rounded-full border py-1 pl-3 pr-1 text-sm"><span className="truncate">{title}</span><button type="button" aria-label={`Remove ${title}`} className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full hover:bg-glass-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1" onClick={() => removeProduct(id)}><X aria-hidden="true" className="h-3.5 w-3.5" /></button></li>; })}</ul>}
        {exclusive && <p className="text-sm">Only Commerce7 products secured to a Customer Tag are shown here. Configure the product&apos;s Security in Commerce7 first, then sync products in SQRATCH.</p>}
        <div className="grid max-h-80 gap-3 overflow-y-auto md:grid-cols-2">{pickerProducts.filter((product) => product.title.toLowerCase().includes(productSearch.toLowerCase())).map((product) => <label key={product.externalId} className="flex cursor-pointer items-center gap-3 rounded-2xl border p-3"><Checkbox checked={form.productIds.includes(product.externalId)} onCheckedChange={(checked) => { if (checked === true) setChosenTitles((current) => ({ ...current, [product.externalId]: product.title })); return exclusive ? setForm((current) => ({ ...current, productIds: checked === true ? [product.externalId] : [], exclusiveTagId: "", isActive: false })) : field("productIds", checked === true ? [...form.productIds, product.externalId] : form.productIds.filter((id) => id !== product.externalId)); }} /><span>{product.title}</span>{exclusive && (product.tagCount ?? 1) > 1 && <span className="text-xs text-muted-foreground">{product.tagCount} Customer Tags</span>}</label>)}</div>
        {pickerLoading && <p role="status" className="flex items-center gap-2 text-sm"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Searching products…</p>}
        {pickerNext && <Button type="button" variant="outline" disabled={pickerLoading} onClick={() => void fetchPicker(pickerMode, searchText, pickerNext, true)}>Load more products</Button>}
        {searchText && !pickerLoading && searched && !pickerProducts.length && <p className="text-sm" role="status">No products match this search.</p>}
        {!pickerProducts.length && !searched && <p className="text-sm">{!exclusive ? "No available products. Sync the Commerce7 catalog." : securityUnknown > 0 ? `Commerce7 Product Security has not been read yet for ${securityUnknown} synchronized product${securityUnknown === 1 ? "" : "s"}, so SQRATCH cannot tell which are secured to a Customer Tag. Go to SQRATCH → Products → Sync; each sync reads Product Security from Commerce7.` : "No eligible exclusive products found. In Commerce7, secure the product to a Customer Tag, save it, then return to SQRATCH → Products and sync."}</p>}
        {exclusive && pickerProducts.length > 0 && securityUnknown > 0 && <p className="text-sm" role="note">Product Security has not been read yet for {securityUnknown} more synchronized product{securityUnknown === 1 ? "" : "s"}; sync products again to check them.</p>}
        {exclusive && <p className="text-sm">Select exactly one exclusive product.</p>}
        {exclusive && exclusiveProductId && <div className="space-y-2">
          {!tagsLoaded && !tagError && <p className="flex items-center gap-2 text-sm" role="status" aria-live="polite"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Loading Customer Tags…</p>}
          {tagError && <p className="text-sm text-destructive" role="alert">{tagError}</p>}
          {tagsLoaded && <label className="block space-y-1.5 text-xs font-medium text-copy-70"><span>Customer Tag SQRATCH grants</span><span className="relative block"><select aria-label="Customer Tag SQRATCH grants" className="block h-9 w-full appearance-none rounded-lg border border-edge/15 bg-inset/20 pl-3 pr-9 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" value={form.exclusiveTagId} onChange={(e) => setForm((current) => ({ ...current, exclusiveTagId: e.target.value, isActive: false }))}><option value="">Choose a Customer Tag</option>{tagsLoaded.tags.map((tag) => <option key={tag.id} value={tag.id} disabled={!tag.selectable}>{tag.title ?? "Unnamed tag"}{tag.reason ? ` (${TAG_REASON_TEXT[tag.reason]})` : ""}</option>)}</select><ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-copy-55" /></span></label>}
          {tagsLoaded && tagsLoaded.tagCount > 1 && <p className="text-sm" role="note">This product is secured to {tagsLoaded.tagCount} Customer Tags. Choose one for SQRATCH to grant; SQRATCH never changes the others. Customers who hold any of the other tags can already buy it in Commerce7.</p>}
          {selectedTag && selectedTag.sharedProductCount > 0 && <p className="text-sm" role="note">This tag also secures {selectedTag.sharedProductCount} other product{selectedTag.sharedProductCount === 1 ? "" : "s"} ({selectedTag.sharedProductTitles.join(", ")}{selectedTag.sharedProductCount > selectedTag.sharedProductTitles.length ? ", …" : ""}). Granting it may unlock those products too.</p>}
          <p className="text-sm">Members need a Commerce7 customer account with the same verified email they use in SQRATCH, and must log in to your Commerce7 store to buy.</p>
        </div>}
      </div>}
      <div className="space-y-2">
        <label className="flex gap-2"><input type="checkbox" aria-describedby={activeBlockers.length ? "commerce7-active-blockers" : undefined} disabled={activeBlockers.length > 0 && !form.isActive} checked={form.isActive} onChange={(e) => field("isActive", e.target.checked)} />Active and open for claims</label>
        {activeBlockers.length > 0 && <div id="commerce7-active-blockers" role="note" className={BLOCKER_BOX}><p className="font-medium">{form.isActive ? "This reward cannot be saved as Active yet. Uncheck Active to save it as a draft:" : "This reward can be saved as a draft but cannot be activated yet:"}</p><ul className="mt-1 list-disc space-y-1 pl-5">{activeBlockers.map((blocker) => <li key={blocker}>{COMMERCE7_ACTIVATION_BLOCKER_TEXT[blocker]}</li>)}</ul></div>}
      </div>
      <div className="flex flex-wrap gap-2"><Button disabled={busy || !data.providers.COMMERCE7}>Save reward</Button>{editing && <Button type="button" variant="outline" disabled={busy} onClick={() => { const fresh = newRewardForm(); setEditing(null); setForm(fresh); setSavedForm(fresh); setProductSearch(""); }}>Cancel edit</Button>}</div>
      </fieldset>
    </form>}
  </div>;
}
