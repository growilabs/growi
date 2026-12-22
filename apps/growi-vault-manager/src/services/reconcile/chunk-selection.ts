export interface SelectedChunk {
  /** The page ids to place in this step, in ascending order. */
  readonly ids: readonly string[];
  /** True when no id after the last of `ids` remains in either source. */
  readonly isLast: boolean;
}

/**
 * Picks the next chunk of a reconcile from the ids read after the cursor from `pages` and
 * from the placement list, each read with `limit` (ascending, distinct page ids; lowercase
 * hex, so string order is id order).
 *
 * Taking the `limit` smallest ids of the union never goes past the last id of a full read:
 * that read alone holds `limit` ids up to its last one. So every id the chunk covers is one
 * both sources have been read up to, and the cursor never skips an unread id.
 */
export function selectChunk(
  pageIds: readonly string[],
  placementIds: readonly string[],
  limit: number,
): SelectedChunk {
  const union = [...new Set([...pageIds, ...placementIds])].sort();
  return {
    ids: union.slice(0, limit),
    isLast:
      pageIds.length < limit &&
      placementIds.length < limit &&
      union.length <= limit,
  };
}
