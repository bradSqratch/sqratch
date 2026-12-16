export type AdminBrandOptionInput = {
  id: string;
  name: string;
};

export type AdminBrandOption = {
  value: string;
  label: string;
  disabled: boolean;
};

export const BRAND_PLACEHOLDER_LABEL = "Choose a brand";

/**
 * Options for the admin brand select. The first option is a disabled empty
 * placeholder so the browser cannot display a brand while the bound value is "".
 */
export function buildBrandOptions(brands: AdminBrandOptionInput[]): AdminBrandOption[] {
  return [
    { value: "", label: BRAND_PLACEHOLDER_LABEL, disabled: true },
    ...brands.map((brand) => ({ value: brand.id, label: brand.name, disabled: false })),
  ];
}

/** True only when a brand is chosen and it exists in the provided list. */
export function isBrandSelectionValid(brandId: string, brands: AdminBrandOptionInput[]): boolean {
  return brandId !== "" && brands.some((brand) => brand.id === brandId);
}
