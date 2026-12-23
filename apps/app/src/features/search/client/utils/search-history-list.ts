import type { ISearchHistory } from '~/features/search/interfaces/search-history';

export const removeHistory = (
  histories: ISearchHistory[] | undefined,
  id: string,
): {
  histories: ISearchHistory[] | undefined;
  removed: ISearchHistory | null;
} => {
  const removed = histories?.find((h) => h._id === id) ?? null;
  if (histories == null || removed == null) {
    return { histories, removed: null };
  }
  return { histories: histories.filter((h) => h._id !== id), removed };
};

// Mirrors the server's order: lastSearchedAt desc, then id desc
const comesBefore = (a: ISearchHistory, b: ISearchHistory): boolean => {
  const diff = a.lastSearchedAt.getTime() - b.lastSearchedAt.getTime();
  return diff !== 0 ? diff > 0 : a._id > b._id;
};

/**
 * Puts the history back where the server would list it.
 * Leaves the list as it is when it is not fetched or already holds the history again.
 */
export const restoreHistory = (
  histories: ISearchHistory[] | undefined,
  history: ISearchHistory,
): ISearchHistory[] | undefined => {
  if (histories == null || histories.some((h) => h._id === history._id)) {
    return histories;
  }
  const index = histories.findIndex((h) => comesBefore(history, h));
  return index < 0
    ? [...histories, history]
    : [...histories.slice(0, index), history, ...histories.slice(index)];
};
