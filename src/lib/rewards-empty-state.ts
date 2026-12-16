/** Where one rewards source (Shopify, Commerce7) stands after its load. */
export type RewardSourceState = {
  /** The source has finished loading, successfully or not. */
  resolved: boolean;
  /** Offers (and claims) the source is showing. */
  count: number;
  /** The source's load failed. */
  hadError: boolean;
};

/**
 * One shared "no rewards" message is only honest when every source has
 * finished, none failed, and none has anything to show. A failed or still
 * loading source could be hiding rewards, so it never counts as empty.
 */
export function shouldShowEmptyRewards(sources: readonly RewardSourceState[]): boolean {
  return (
    sources.length > 0 &&
    sources.every((source) => source.resolved && !source.hadError && source.count === 0)
  );
}
