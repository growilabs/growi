import type { ISearchHistory } from '~/features/search/interfaces/search-history';

/** Number of SearchMethodMenuItem entries rendered for the given input (1 when blank, 3 otherwise). */
export const getSearchMethodMenuItemCount = (searchKeyword: string): number =>
  searchKeyword.trim().length === 0 ? 1 : 3;

/**
 * A history is held by its id, so the highlight stays on it when rows move;
 * any other menu item is held by its menu index.
 */
export type Highlight = string | number | null;

/** null when the highlighted history is not in `histories`. */
export const toHighlightedIndex = (
  highlight: Highlight,
  startIndex: number,
  histories: readonly ISearchHistory[],
): number | null => {
  if (typeof highlight !== 'string') {
    return highlight;
  }
  const position = histories.findIndex((h) => h._id === highlight);
  return position < 0 ? null : startIndex + position;
};

export const toHighlight = (
  index: number | null,
  startIndex: number,
  histories: readonly ISearchHistory[],
): Highlight =>
  index == null ? null : (histories[index - startIndex]?._id ?? index);

/**
 * A highlighted history that is deleted hands the highlight to the one taking its row,
 * else to the one above, or to none. Any other highlight is left as it is.
 * `histories` is the whole list before the deletion, so the one beyond `limit` can move up.
 */
export const nextHighlightAfterDelete = (
  highlight: Highlight,
  deletedId: string,
  histories: readonly ISearchHistory[],
  limit: number,
): Highlight => {
  if (highlight !== deletedId) {
    return highlight;
  }
  const position = histories.findIndex((h) => h._id === deletedId);
  const remaining = histories
    .filter((h) => h._id !== deletedId)
    .slice(0, limit);
  return remaining[Math.min(position, remaining.length - 1)]?._id ?? null;
};
