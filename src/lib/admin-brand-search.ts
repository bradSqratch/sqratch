export type AdminBrandSearchConnection = {
  provider: string;
  externalAccountLabel: string;
};

export type AdminBrandSearchInput = {
  name: string;
  slug: string;
  connections?: AdminBrandSearchConnection[];
};

function providerName(provider: string): string {
  return provider === "COMMERCE7" ? "Commerce7" : "Shopify";
}

function normalise(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Client-side brand filter for the admin brands list. Matches a case-insensitive
 * substring of the brand name, slug, provider name or connected store/account name.
 * An empty query returns the input list unchanged.
 */
export function filterBrands<T extends AdminBrandSearchInput>(brands: T[], query: string): T[] {
  // The slug is shown with a leading slash, so accept "/slug" as well as "slug".
  const needle = normalise(query).replace(/^\//, "");
  if (!needle) return brands;

  return brands.filter((brand) => {
    const fields = [
      brand.name,
      brand.slug,
      ...(brand.connections ?? []).flatMap((connection) => [
        providerName(connection.provider),
        connection.externalAccountLabel,
      ]),
    ];
    return fields.some((field) => normalise(field).includes(needle));
  });
}
