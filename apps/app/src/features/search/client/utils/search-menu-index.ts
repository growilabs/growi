import type { ISearchHistory } from '~/features/search/interfaces/search-history';

/** Number of SearchMethodMenuItem entries rendered for the given input (1 when blank, 3 otherwise). */
export const getSearchMethodMenuItemCount = (searchKeyword: string): number =>
  searchKeyword.trim().length === 0 ? 1 : 3;

export const resolveHighlightedHistory = (
  highlightedIndex: number | null,
  startIndex: number,
  histories: readonly ISearchHistory[],
): ISearchHistory | null => {
  if (highlightedIndex == null) {
    return null;
  }
  return histories[highlightedIndex - startIndex] ?? null;
};

/**
 * Keeps the highlight on the same history: the same index, one less when the deleted history
 * (`deletedIndex`, a menu index) is above it, clamped to the last remaining history,
 * or null when none remain. A missing highlight or one on an item before the histories is left as it is.
 * `remainingCount` is the number of histories visible after the deletion,
 * i.e. `min(total - 1, SEARCH_HISTORY_DISPLAY_LIMIT)` (the 11th history moves up into view).
 */
export const nextHighlightedIndexAfterDelete = (
  highlightedIndex: number | null,
  deletedIndex: number,
  startIndex: number,
  remainingCount: number,
): number | null => {
  if (highlightedIndex == null || highlightedIndex < startIndex) {
    return highlightedIndex;
  }
  if (remainingCount <= 0) {
    return null;
  }
  const shiftedIndex =
    deletedIndex < highlightedIndex ? highlightedIndex - 1 : highlightedIndex;
  return Math.min(shiftedIndex, startIndex + remainingCount - 1);
};
