import type { ISearchHistory } from '~/features/search/interfaces/search-history';

export type RemovedHistory = {
  history: ISearchHistory;
  index: number;
};

export const removeHistory = (
  histories: ISearchHistory[] | undefined,
  id: string,
): {
  histories: ISearchHistory[] | undefined;
  removed: RemovedHistory | null;
} => {
  const index = histories?.findIndex((h) => h._id === id) ?? -1;
  if (histories == null || index < 0) {
    return { histories, removed: null };
  }
  return {
    histories: histories.filter((h) => h._id !== id),
    removed: { history: histories[index], index },
  };
};

/**
 * Puts the history back where it was removed from, or at the end when the list has since shrunk.
 * Leaves the list as it is when it is not fetched or already holds the history again.
 */
export const restoreHistory = (
  histories: ISearchHistory[] | undefined,
  { history, index }: RemovedHistory,
): ISearchHistory[] | undefined => {
  if (histories == null || histories.some((h) => h._id === history._id)) {
    return histories;
  }
  return [...histories.slice(0, index), history, ...histories.slice(index)];
};
