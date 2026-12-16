/** Pure helpers for the QR batches page. */

type BatchLike = { id: string; archivedAt?: string | null; redemptionStoppedAt?: string | null };

/**
 * "Batch created. Ready to print." is advice about ONE batch, so it must be checked against that
 * batch as it is now. The creation URL alone is not proof: stopping redemptions, archiving or
 * deleting the batch reloads the list without clearing the URL, and a bookmarked link can outlive
 * the batch. Suppressed for a batch that is missing, stopped or archived.
 */
export function shouldShowCreatedBanner(input: {
  created: string;
  batchId: string;
  batches: ReadonlyArray<BatchLike>;
}): boolean {
  if (input.created !== "1" || !input.batchId) return false;
  const batch = input.batches.find((candidate) => candidate.id === input.batchId);
  if (!batch) return false;
  return !batch.redemptionStoppedAt && !batch.archivedAt;
}

/**
 * Where keyboard focus goes when a row disappears: the next row, else the previous one, else
 * nothing (the caller falls back to the list heading).
 */
export function pickFocusAfterRemoval(ids: ReadonlyArray<string>, removedId: string): string | null {
  const index = ids.indexOf(removedId);
  if (index === -1) return null;
  return ids[index + 1] ?? ids[index - 1] ?? null;
}
