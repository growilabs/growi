import type { IPageHasId } from '@growi/core';
import { mock } from 'vitest-mock-extended';

import type {
  IFacetedSearchResult,
  IPageWithSearchMeta,
} from '~/interfaces/search';

import { mergeInfiniteAttachmentSearchResult } from './merge-infinite-attachment-search-result';

const item = (id: string): IPageWithSearchMeta =>
  mock<IPageWithSearchMeta>({ data: mock<IPageHasId>({ _id: id }) });

const chunk = (
  ids: string[],
  hitsCount = ids.length,
): IFacetedSearchResult => ({
  data: ids.map(item),
  meta: {
    facet: 'attachments',
    total: null,
    hitsCount,
    primaryResultIncomplete: false,
  },
});

const idsOf = (pages: IPageWithSearchMeta[]) => pages.map((p) => p.data._id);

describe('mergeInfiniteAttachmentSearchResult', () => {
  it('is neither empty nor at the end before the first chunk arrives', () => {
    expect(mergeInfiniteAttachmentSearchResult(undefined, 50)).toEqual({
      pages: [],
      isEmpty: false,
      isReachingEnd: false,
    });
  });

  it('concatenates chunks in order', () => {
    const result = mergeInfiniteAttachmentSearchResult(
      [chunk(['a', 'b'], 2), chunk(['c'], 2)],
      2,
    );
    expect(idsOf(result.pages)).toEqual(['a', 'b', 'c']);
    expect(result.isEmpty).toBe(false);
  });

  it('keeps only the first occurrence of a page that appears in two chunks', () => {
    const result = mergeInfiniteAttachmentSearchResult(
      [chunk(['a', 'b'], 2), chunk(['b', 'c'], 2)],
      2,
    );
    expect(idsOf(result.pages)).toEqual(['a', 'b', 'c']);
  });

  it('is not reaching the end after a full first chunk even though total is null', () => {
    const result = mergeInfiniteAttachmentSearchResult([chunk(['a'], 50)], 50);
    expect(result.isReachingEnd).toBe(false);
    expect(result.isEmpty).toBe(false);
  });

  it('reaches the end when the last chunk has fewer hits than the limit', () => {
    const result = mergeInfiniteAttachmentSearchResult(
      [chunk(['a'], 50), chunk(['b'], 49)],
      50,
    );
    expect(result.isReachingEnd).toBe(true);
  });

  it('judges the end by hitsCount, not by the number of items kept', () => {
    const result = mergeInfiniteAttachmentSearchResult([chunk([], 50)], 50);
    expect(result.isReachingEnd).toBe(false);
    expect(result.isEmpty).toBe(true);
  });

  it('is empty and at the end when the only chunk has no hits', () => {
    const result = mergeInfiniteAttachmentSearchResult([chunk([], 0)], 50);
    expect(result).toEqual({ pages: [], isEmpty: true, isReachingEnd: true });
  });

  it('is not empty when a later chunk has items although the first has none', () => {
    const result = mergeInfiniteAttachmentSearchResult(
      [chunk([], 50), chunk(['a'], 1)],
      50,
    );
    expect(result.isEmpty).toBe(false);
  });
});
