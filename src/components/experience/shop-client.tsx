"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { ExternalLink } from "lucide-react";
import {
  ErrorView,
  ExperienceShell,
  LoadingView,
  PageCard,
} from "@/components/experience/experience-shell";
import { getErrorMessage } from "@/components/experience/client-utils";
import { useExperience } from "@/components/experience/use-experience";
import { Commerce7RewardsClient } from "@/components/rewards/commerce7-rewards-client";
import { ShopifyShopRewardCard } from "@/components/rewards/shopify-shop-reward-card";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { shouldShowEmptyRewards, type RewardSourceState } from "@/lib/rewards-empty-state";
import { groupShopProducts } from "@/lib/commerce/shop-grouping";
import {
  isSafeClickPathSegment,
  parsePublicShopEnvelope,
  type PublicShopResponse,
} from "@/lib/commerce/public-commerce-response";

/**
 * The response shape is owned by `parsePublicShopEnvelope`/
 * `parsePublicShopResponse`, which are what actually prove a payload matches
 * at runtime. Aliasing rather than re-declaring keeps the rendered shape and
 * the validated shape from drifting — a re-declared copy would still compile
 * after the validator tightened.
 */
type ShopResponse = PublicShopResponse;
type ShopProduct = ShopResponse["products"][number];

function ProductTitle({ title }: { title: string }) {
  const clip = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const animation = useRef<Animation | null>(null);
  const [expanded, setExpanded] = useState(false);

  function stop() {
    animation.current?.cancel();
    animation.current = null;
  }

  function reveal() {
    stop();
    if (!clip.current || !text.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const distance = text.current.scrollWidth - clip.current.clientWidth;
    if (distance <= 0) return;
    const travel = Math.max(600, distance * 12); // about 80px/s: readable, and long titles do not take half a minute
    animation.current = text.current.animate(
      [{ transform: "translateX(0)", offset: 0 }, { transform: `translateX(-${distance}px)`, offset: travel / (travel * 2 + 1500) }, { transform: `translateX(-${distance}px)`, offset: (travel + 1500) / (travel * 2 + 1500) }, { transform: "translateX(0)", offset: 1 }],
      { duration: travel * 2 + 1500, delay: 400, easing: "linear" },
    );
  }

  useEffect(() => () => stop(), []);
  return (
    <div className="min-w-0">
      <h3 className="text-lg font-semibold leading-snug text-brand">
        <button type="button" className="block max-w-full text-left focus-visible:outline-2 focus-visible:outline-ring"
          aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}
          onMouseEnter={reveal} onMouseLeave={stop} onFocus={reveal} onBlur={stop}>
          <span ref={clip} className="block overflow-hidden text-ellipsis whitespace-nowrap">
            <span ref={text} className="inline-block whitespace-nowrap align-bottom" aria-hidden="true">{title}</span>
          </span>
          <span className="sr-only">{title}</span>
        </button>
      </h3>
      {expanded && <p className="mt-1 break-words text-sm text-copy-70">{title}</p>}
    </div>
  );
}

export function ExperienceShopClient({
  experienceSlug,
}: {
  experienceSlug: string;
}) {
  const { data, loading, error, reload } = useExperience(experienceSlug);

  // `experience`/`campaign` are stable across pages (the server returns them
  // identically on every page); only `products` accumulates.
  const [rewardsOpen, setRewardsOpen] = useState(false);
  const [rewardsVisited, setRewardsVisited] = useState(false);
  const [shopifyRewards, setShopifyRewards] = useState<RewardSourceState>({ resolved: false, count: 0, hadError: false });
  const [commerceRewards, setCommerceRewards] = useState<RewardSourceState>({ resolved: false, count: 0, hadError: false });
  const shopifyResolved = useCallback((count: number, hadError: boolean) => setShopifyRewards({ resolved: true, count, hadError }), []);
  const commerceResolved = useCallback((count: number, hadError: boolean) => setCommerceRewards({ resolved: true, count, hadError }), []);
  const [shopMeta, setShopMeta] = useState<Pick<ShopResponse, "experience" | "campaign"> | null>(
    null,
  );
  useEffect(() => {
    setShopifyRewards({ resolved: false, count: 0, hadError: false });
    setCommerceRewards({ resolved: false, count: 0, hadError: false });
  }, [experienceSlug]);
  const [products, setProducts] = useState<ShopProduct[]>([]);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);

  const [shopLoading, setShopLoading] = useState(false);
  // True once the first products request has finished (success OR failure).
  // Rewards load on their own and never wait for, or depend on, products; this
  // only tells the Commerce7 panel when the campaign context is known or known
  // to be unavailable, so it does not mount twice with a guessed context.
  const [shopSettled, setShopSettled] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [shopError, setShopError] = useState<string | null>(null);
  const [clickingId, setClickingId] = useState<string | null>(null);
  const [failedImageIds, setFailedImageIds] = useState<Set<string>>(
    () => new Set(),
  );

  // Discards a superseded response — e.g. a slow first-page request that
  // resolves after a second render already started a fresh load.
  const requestSeq = useRef(0);

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const seq = ++requestSeq.current;
      const isFirstPage = cursor === null;
      if (isFirstPage) {
        setShopLoading(true);
      } else {
        setLoadingMore(true);
      }
      setShopError(null);

      try {
        // A PLAIN `fetch`, deliberately NOT `fetchJson`. This endpoint
        // answers `{ data, meta }` with `meta` OUTSIDE `data`, and
        // `fetchJson` returns only `json.data` — which would silently drop
        // `meta` entirely, exactly as it once did for the Brand campaign
        // products page's "Load more" control. See `parsePublicShopEnvelope`.
        const response = await fetch(
          `/api/public/experience/${encodeURIComponent(experienceSlug)}/products${
            cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""
          }`,
          { credentials: "include" },
        );
        const body: unknown = await response.json().catch(() => null);

        if (!response.ok) {
          const message = (body as { error?: string } | null)?.error;
          throw new Error(message || "Failed to load shop products.");
        }

        // Validated at RUNTIME, not merely cast. `fetchJson`'s final
        // statement is `as T` — a compile-time claim only — and a body
        // missing `products` previously reached the render and threw on
        // `shopData?.products.length`, a white screen for a public shopper.
        const parsed = parsePublicShopEnvelope(body);

        if (seq !== requestSeq.current) {
          return; // superseded by a newer request
        }

        if (!parsed) {
          // Deliberately NOT an empty catalog: a genuinely empty shop parses
          // to `products: []` and renders the empty state below. `null`
          // means the payload itself was malformed, which is an error.
          if (isFirstPage) {
            setShopMeta(null);
            setProducts([]);
          }
          setShopError("Failed to load shop products.");
          return;
        }

        setShopMeta({ experience: parsed.data.experience, campaign: parsed.data.campaign });
        setProducts((current) =>
          isFirstPage ? parsed.data.products : [...current, ...parsed.data.products],
        );
        setHasNextPage(parsed.meta.hasNextPage);
        setNextCursor(parsed.meta.nextCursor);
        if (isFirstPage) {
          setFailedImageIds(new Set());
        }
      } catch (loadError) {
        if (seq !== requestSeq.current) {
          return; // superseded
        }
        setShopError(getErrorMessage(loadError, "Failed to load shop products."));
      } finally {
        if (seq === requestSeq.current) {
          setShopLoading(false);
          setLoadingMore(false);
          if (isFirstPage) setShopSettled(true);
        }
      }
    },
    [experienceSlug],
  );

  useEffect(() => {
    if (!data) {
      return;
    }

    void fetchPage(null);
    // Only the FIRST page should reload when the Experience context changes;
    // `fetchPage`'s own identity is stable across renders (memoized on
    // `experienceSlug` alone), so this does not re-fire on every keystroke
    // or state update.
  }, [data, fetchPage]);

  function handleLoadMore() {
    if (!hasNextPage || !nextCursor || loadingMore) {
      return;
    }
    void fetchPage(nextCursor);
  }

  function handleOpenProduct(product: ShopProduct) {
    // Every public shop product is a persisted canonical catalog product, so it
    // always carries one of these two opaque server-side click ids: a
    // campaign-scoped assignment id, or a brand-storefront catalog id. A
    // campaign-scoped card uses its assignment id so a direct Experience union
    // never has to choose a campaign in the browser.
    //
    // There is deliberately NO raw-`productUrl` fallback. Opening the merchant
    // URL directly would bypass the public-storefront gate (a product with no
    // reachable storefront URL 404s), the campaign-scope check, and click
    // attribution. If neither id is present the item is not a canonical catalog
    // product and is simply not clickable.
    //
    // Both ids are interpolated into a URL PATH, so each is re-checked against
    // the path-safe alphabet at the point of use. `parsePublicShopResponse`
    // already rejects a card carrying an unsafe id, so this can only fire if a
    // future caller renders an unvalidated card — it fails closed (not
    // clickable) rather than addressing an unintended endpoint.
    const target = isSafeClickPathSegment(product.campaignAssignmentId)
      ? `/api/public/experience/${encodeURIComponent(experienceSlug)}/products/click/campaign/${product.campaignAssignmentId}`
      : isSafeClickPathSegment(product.campaignProductId)
        ? `/api/public/experience/${encodeURIComponent(experienceSlug)}/products/click/catalog/${product.campaignProductId}`
        : null;

    if (!target) {
      return;
    }

    setClickingId(product.id);
    // The server-side click hop is the sole commerce click evidence.
    window.open(target, "_blank", "noopener,noreferrer");
    setClickingId((current) => (current === product.id ? null : current));
  }

  if (loading) {
    return <LoadingView label="Loading shop..." />;
  }

  if (error || !data) {
    return <ErrorView
        message={error || "Experience not found."}
        onRetry={reload}
        href={`/x/${experienceSlug}`}
        backLabel="Back to experience"
      />;
  }

  const grouped = groupShopProducts(products);
  const renderProduct = (product: (typeof products)[number]) => (
              <PageCard
                key={product.id}
                className="flex min-w-0 flex-col overflow-hidden !py-0 [&_[data-slot=card-content]]:flex [&_[data-slot=card-content]]:flex-1 [&_[data-slot=card-content]]:flex-col [&_[data-slot=card-content]]:p-4 sm:[&_[data-slot=card-content]]:p-5"
              >
                <div className="flex flex-1 flex-col">
                  <div className="overflow-hidden rounded-3xl border border-edge/10">
                    {product.imageUrl && !failedImageIds.has(product.id) ? (
                      <Image
                        src={product.imageUrl}
                        alt={product.title}
                        width={640}
                        height={480}
                        unoptimized
                        onError={() => {
                          setFailedImageIds((current) => {
                            if (current.has(product.id)) return current;
                            const next = new Set(current);
                            next.add(product.id);
                            return next;
                          });
                        }}
                        /* Provider product images (Commerce7 wine bottle
                           shots especially) legitimately vary in aspect
                           ratio. `object-cover` CROPPED them — a tall
                           bottle lost its top and base inside this 4/3
                           canvas. `object-contain` keeps the fixed card
                           footprint every row depends on while showing
                           the entire source image, matching the Brand
                           catalog thumbnail fix. */
                        className="aspect-[4/3] w-full bg-glass-5 object-contain p-2"
                      />
                    ) : (
                      <div className="flex aspect-[4/3] items-center justify-center bg-[linear-gradient(135deg,rgba(96,165,250,0.18),rgba(34,197,94,0.10),rgba(var(--scene-rgb),0.45))] text-sm text-copy-45">
                        No image
                      </div>
                    )}
                  </div>

                  <div className="mt-3 flex min-w-0 flex-1 flex-col">
                    <ProductTitle title={product.title} />
                    <p className="mt-1 min-h-[1.5em] text-sm font-medium text-ink">
                      {product.priceText || "See price in store"}
                    </p>
                    <div className="mt-2 h-[4.5em] text-sm leading-normal text-copy-65">
                      <p className="line-clamp-3 break-words [overflow-wrap:anywhere]">{product.description || ""}</p>
                    </div>

                    <div className="mt-auto pt-3">
                      <Button
                        type="button"
                        onClick={() => handleOpenProduct(product)}
                        disabled={clickingId === product.id}
                        className="w-full rounded-full border border-[#c73484] bg-[#c73484] text-[#e5e6ea] hover:bg-[#b72f78] hover:text-[#e5e6ea]"
                      >
                        {clickingId === product.id ? (
                          "Opening..."
                        ) : (
                          <>
                            View product
                            <ExternalLink aria-hidden="true" className="size-4" />
                            <span className="sr-only">(opens in a new tab)</span>
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                </div>
              </PageCard>
  );

  return (
    <ExperienceShell
      experience={data}
      activeTab="shop"
      actions={
        <p className="text-sm leading-6 text-copy-65">
          Products open the merchant storefront in a new tab.
        </p>
      }
    >
      <div className="space-y-6">
        {shopLoading || !shopSettled ? (
          <PageCard>
            <p role="status" className="text-sm text-copy-65">Loading products...</p>
          </PageCard>
        ) : shopError && products.length === 0 ? (
          <PageCard>
            <div role="alert" className="flex flex-wrap items-center gap-3">
              <p className="text-sm text-red-700 dark:text-red-300">
                Products could not be loaded. {shopError}
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => void fetchPage(null)}
                className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
              >
                Retry
              </Button>
            </div>
          </PageCard>
        ) : (
          <>
            {products.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-edge/15 bg-inset/20 p-5 text-sm text-copy-65">
                No products have been linked to this experience yet.
              </p>
            ) : (
              <>
              {grouped.featured.map((group, index) => (
                <section key={`featured-${group.campaign ?? index}`} className="space-y-4">
                  <h2 className="text-xl font-semibold text-brand">
                    {grouped.featured.length > 1 && group.campaign ? group.campaign : "Featured"}
                  </h2>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6 lg:grid-cols-3">{group.items.map(renderProduct)}</div>
                </section>
              ))}
              {grouped.more.length > 0 ? (
                <section className="space-y-4">
                  {grouped.featured.length > 0 ? (
                    <h2 className="text-xl font-semibold text-brand">More from the brand</h2>
                  ) : null}
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6 lg:grid-cols-3">{grouped.more.map(renderProduct)}</div>
                </section>
              ) : null}

              {shopError && (
                <PageCard>
                  <p className="text-sm text-red-700 dark:text-red-300">{shopError}</p>
                </PageCard>
              )}

              {hasNextPage && (
                <div className="flex justify-center">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={loadingMore}
                    onClick={handleLoadMore}
                    className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
                  >
                    {loadingMore ? "Loading..." : "Load more products"}
                  </Button>
                </div>
              )}
              </>
            )}
          </>
        )}

        {/* Points rewards are independent of products: a product failure or an empty catalog never
            hides them. They load only when the visitor opens this section; each panel owns its own
            loading, failed (with Retry) and empty states. */}
        <Collapsible
          open={rewardsOpen}
          onOpenChange={(open) => { setRewardsOpen(open); if (open) setRewardsVisited(true); }}
          className="rounded-lg border border-edge/10 bg-inset/10"
        >
          <CollapsibleTrigger className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm">
            <span className="min-w-0">
              <span className="font-medium">Use your points</span>
              <span className="text-copy-65"> &middot; rewards you can claim</span>
            </span>
            <span className="shrink-0 text-xs text-copy-65">{rewardsOpen ? "Hide" : "Show"}</span>
          </CollapsibleTrigger>
          <CollapsibleContent forceMount>
            {rewardsVisited ? (
              <div className="space-y-6 border-t border-edge/10 px-4 py-4">
                <ShopifyShopRewardCard key={experienceSlug} experienceSlug={experienceSlug} onResolved={shopifyResolved} />
                {/* Commerce7 needs the campaign from the products response. Until then say so, but only once
                    Shopify has stopped showing its own loader, so the panel is never blank or doubly loading. */}
                {!shopSettled && shopifyRewards.resolved && (
                  <p role="status" aria-busy="true" className="text-sm text-copy-65">Loading more rewards…</p>
                )}
                {shopSettled && (
                  <Commerce7RewardsClient
                    experienceSlug={experienceSlug}
                    campaignId={shopMeta?.campaign?.id}
                    onResolved={commerceResolved}
                    hideEmptyState
                  />
                )}
                {shopSettled && shouldShowEmptyRewards([shopifyRewards, commerceRewards]) && (
                  <p className="text-sm text-copy-65">No rewards to claim right now.</p>
                )}
              </div>
            ) : null}
          </CollapsibleContent>
        </Collapsible>
      </div>
    </ExperienceShell>
  );
}
