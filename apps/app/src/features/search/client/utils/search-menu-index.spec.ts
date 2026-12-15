import type { ISearchHistory } from '~/features/search/interfaces/search-history';

import {
  getSearchMethodMenuItemCount,
  nextHighlightedIndexAfterDelete,
  resolveHighlightedHistory,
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

describe('resolveHighlightedHistory', () => {
  const histories: ISearchHistory[] = ['a', 'b', 'c'].map((keyword) => ({
    _id: `id-${keyword}`,
    keyword,
    lastSearchedAt: new Date(0),
  }));
  const startIndex = 1;

  it('returns the history at the highlighted position', () => {
    expect(resolveHighlightedHistory(1, startIndex, histories)).toBe(
      histories[0],
    );
    expect(resolveHighlightedHistory(3, startIndex, histories)).toBe(
      histories[2],
    );
  });

  it('returns null when nothing is highlighted', () => {
    expect(resolveHighlightedHistory(null, startIndex, histories)).toBeNull();
  });

  it('returns null when the highlight is before the history section', () => {
    expect(resolveHighlightedHistory(0, startIndex, histories)).toBeNull();
  });

  it('returns null when the highlight is past the last history', () => {
    expect(resolveHighlightedHistory(4, startIndex, histories)).toBeNull();
  });
});

describe('nextHighlightedIndexAfterDelete', () => {
  const startIndex = 1;

  it('keeps the same index when a later history takes its place', () => {
    expect(nextHighlightedIndexAfterDelete(2, 2, startIndex, 3)).toBe(2);
  });

  it('moves to the previous history when the last visible one was deleted', () => {
    // 3 histories before deletion at indices 1..3; deleting index 3 leaves 2
    expect(nextHighlightedIndexAfterDelete(3, 3, startIndex, 2)).toBe(2);
  });

  it('keeps the same index when an 11th history moves up into view', () => {
    // 10 visible, 11+ exist: the visible count stays 10 after deleting index 10
    expect(nextHighlightedIndexAfterDelete(10, 10, startIndex, 10)).toBe(10);
  });

  it('moves the highlight up by one when a history above it is deleted', () => {
    // histories at indices 1..4; highlight on index 3, delete index 1
    expect(nextHighlightedIndexAfterDelete(3, 1, startIndex, 3)).toBe(2);
  });

  it('keeps the highlight when a history below it is deleted', () => {
    expect(nextHighlightedIndexAfterDelete(2, 4, startIndex, 3)).toBe(2);
  });

  it('returns null when no history remains', () => {
    expect(nextHighlightedIndexAfterDelete(1, 1, startIndex, 0)).toBeNull();
  });

  it('keeps a highlight on an item before the histories', () => {
    expect(nextHighlightedIndexAfterDelete(0, 1, startIndex, 0)).toBe(0);
  });

  it('keeps no highlight when nothing is highlighted', () => {
    expect(nextHighlightedIndexAfterDelete(null, 1, startIndex, 2)).toBeNull();
  });
});
