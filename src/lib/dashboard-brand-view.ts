/**
 * Client-side brand reconciliation for the Brand Admin Overview.
 *
 * The server is the only authority on which brand the dashboard describes: it
 * resolves the active brand from the signed-in user's memberships and never
 * scopes anything from a client-supplied id. The expected-brand header below is
 * only a stale-view check, compared against that server-resolved brand.
 */
export const EXPECTED_BRAND_HEADER = "x-sqratch-expected-brand";

export type SummaryBrand = { id: string; name: string };

/** The brand a Brand Admin summary was computed for, or null when it carries none. */
export function readSummaryBrand(summary: { cards?: unknown } | null | undefined): SummaryBrand | null {
  const brand = (summary?.cards as { activeBrand?: unknown } | undefined)?.activeBrand as
    | { id?: unknown; name?: unknown }
    | null
    | undefined;
  if (!brand || typeof brand.id !== "string" || !brand.id) return null;
  return { id: brand.id, name: typeof brand.name === "string" ? brand.name : "" };
}

/** True when the server refused the request because the active brand is no longer the one on screen. */
export function isBrandContextMismatch(status: number | undefined, body: unknown): boolean {
  return status === 409 && (body as { code?: unknown } | null | undefined)?.code === "BRAND_CONTEXT_MISMATCH";
}

export type SummaryBrandChange = "initial" | "same" | "switched";

/** Compares the brand currently on screen with the brand an incoming response was computed for. */
export function reconcileSummaryBrand(
  displayedBrandId: string | null,
  incomingBrandId: string | null,
): SummaryBrandChange {
  if (!displayedBrandId) return "initial";
  return displayedBrandId === incomingBrandId ? "same" : "switched";
}

/** Request headers for a refresh: names the brand on screen so a changed active brand is detected. */
export function expectedBrandHeaders(displayedBrandId: string | null): Record<string, string> | undefined {
  return displayedBrandId ? { [EXPECTED_BRAND_HEADER]: displayedBrandId } : undefined;
}
