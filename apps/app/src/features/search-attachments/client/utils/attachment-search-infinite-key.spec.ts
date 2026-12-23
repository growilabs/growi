import type { IFacetedSearchResult } from '~/interfaces/search';

import { getAttachmentSearchInfiniteKey } from './attachment-search-infinite-key';

const chunk = (hitsCount: number): IFacetedSearchResult => ({
  data: [],
  meta: {
    facet: 'attachments',
    total: null,
    hitsCount,
    primaryResultIncomplete: false,
  },
});

describe('getAttachmentSearchInfiniteKey', () => {
  it('returns the first key with offset 0 and no previous chunk', () => {
    expect(getAttachmentSearchInfiniteKey(0, null, 'foo', 50)).toEqual([
      '/search/attachments/infinite',
      'foo',
      0,
      { limit: 50 },
    ]);
  });

  it('returns null when the query is null or empty', () => {
    expect(getAttachmentSearchInfiniteKey(0, null, null, 50)).toBeNull();
    expect(getAttachmentSearchInfiniteKey(0, null, '', 50)).toBeNull();
  });

  it('continues with offset = pageIndex * limit when the previous chunk was full', () => {
    expect(getAttachmentSearchInfiniteKey(2, chunk(50), 'foo', 50)).toEqual([
      '/search/attachments/infinite',
      'foo',
      100,
      { limit: 50 },
    ]);
  });

  it('returns null when the previous chunk had fewer hits than the limit', () => {
    expect(getAttachmentSearchInfiniteKey(1, chunk(49), 'foo', 50)).toBeNull();
  });

  it('gives different keys for different queries or limits', () => {
    expect(getAttachmentSearchInfiniteKey(0, null, 'foo', 50)).not.toEqual(
      getAttachmentSearchInfiniteKey(0, null, 'bar', 50),
    );
    expect(getAttachmentSearchInfiniteKey(0, null, 'foo', 50)).not.toEqual(
      getAttachmentSearchInfiniteKey(0, null, 'foo', 20),
    );
  });
});
