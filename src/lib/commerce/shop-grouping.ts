/**
 * Groups the public Shop catalog for display: campaign-featured products first (under a
 * campaign heading only when more than one campaign is present), then everything else.
 *
 * Pure. It never changes which products are shown, their order within a group, their
 * links or click attribution; it only dedupes by id (first wins) and sorts into sections.
 */
export type GroupableShopProduct = {
  id: string;
  source: string;
  productCampaign?: { id?: string | null; name: string } | null;
};

export type FeaturedGroup<T> = { campaign: string | null; items: T[] };

export type GroupedShopProducts<T> = {
  featured: Array<FeaturedGroup<T>>;
  more: T[];
};

export function groupShopProducts<T extends GroupableShopProduct>(products: readonly T[]): GroupedShopProducts<T> {
  const seen = new Set<string>();
  const featuredByCampaign = new Map<string, FeaturedGroup<T>>();
  const more: T[] = [];

  for (const product of products) {
    if (seen.has(product.id)) continue;
    seen.add(product.id);

    if (product.source === "CAMPAIGN_PRODUCT") {
      const name = product.productCampaign?.name ?? null;
      const key = product.productCampaign?.id ?? name ?? "";
      const group = featuredByCampaign.get(key) ?? { campaign: name, items: [] };
      group.items.push(product);
      featuredByCampaign.set(key, group);
    } else {
      more.push(product);
    }
  }

  return { featured: [...featuredByCampaign.values()], more };
}
