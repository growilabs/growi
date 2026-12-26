import type { ISearchHistory } from '~/features/search/interfaces/search-history';

import {
  getSearchMethodMenuItemCount,
  nextHighlightAfterDelete,
  toHighlight,
  toHighlightedIndex,
} from './search-menu-index';

describe('getSearchMethodMenuItemCount', () => {
  it('returns 1 for an empty input', () => {
    expect(getSearchMethodMenuItemCount('')).toBe(1);
  });

  it('returns 1 for a whitespace-only input', () => {
    expect(getSearchMethodMenuItemCount('   ')).toBe(1);
  });

  it('returns 3 when a keyword is entered', () => {
    expect(getSearchMethodMenuItemCount('growi')).toBe(3);
  });
});

const histories: ISearchHistory[] = ['a', 'b', 'c'].map((keyword) => ({
  _id: `id-${keyword}`,
  keyword,
  lastSearchedAt: new Date(0),
}));
const startIndex = 1;

describe('toHighlightedIndex', () => {
  it('follows the highlighted history to the row it is on', () => {
    expect(toHighlightedIndex('id-c', startIndex, histories)).toBe(3);
    expect(toHighlightedIndex('id-c', startIndex, histories.slice(1))).toBe(2);
  });

  it('highlights nothing when the highlighted history is gone', () => {
    expect(
      toHighlightedIndex('id-a', startIndex, histories.slice(1)),
    ).toBeNull();
  });

  it('keeps the index of another item, or no highlight', () => {
    expect(toHighlightedIndex(0, startIndex, histories)).toBe(0);
    expect(toHighlightedIndex(null, startIndex, histories)).toBeNull();
  });
});

describe('toHighlight', () => {
  it('holds a history row by its id', () => {
    expect(toHighlight(2, startIndex, histories)).toBe('id-b');
  });

  it('holds any other row by its index', () => {
    expect(toHighlight(0, startIndex, histories)).toBe(0);
    expect(toHighlight(4, startIndex, histories)).toBe(4);
    expect(toHighlight(null, startIndex, histories)).toBeNull();
  });
});

describe('nextHighlightAfterDelete', () => {
  const next = (
    highlight: string | number | null,
    deletedId: string,
    limit = 10,
    list = histories,
  ) => nextHighlightAfterDelete(highlight, deletedId, list, limit);

  it('moves to the history taking the row of the deleted one', () => {
    expect(next('id-b', 'id-b')).toBe('id-c');
  });

  it('moves to the previous history when the last one was deleted', () => {
    expect(next('id-c', 'id-c')).toBe('id-b');
  });

  it('moves to the history coming into view from beyond the limit', () => {
    expect(next('id-b', 'id-b', 2)).toBe('id-c');
  });

  it('highlights nothing when no history remains', () => {
    expect(next('id-a', 'id-a', 10, histories.slice(0, 1))).toBeNull();
  });

  it('keeps a highlight that is not on the deleted history', () => {
    expect(next('id-c', 'id-a')).toBe('id-c');
    expect(next(0, 'id-a')).toBe(0);
    expect(next(null, 'id-a')).toBeNull();
  });
});
