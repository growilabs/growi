import type { IFacetedSearchResult } from '~/interfaces/search';

export const getAttachmentSearchInfiniteKey = (
  pageIndex: number,
  previous: IFacetedSearchResult | null,
  query: string | null,
  limit: number,
):
  | readonly [
      '/search/attachments/infinite',
      string,
      number,
      { readonly limit: number },
    ]
  | null => {
  if (query == null || query.length === 0) {
    return null;
  }

  // `hitsCount` is counted before pages missing from MongoDB are dropped, so
  // it (not `data.length`) tells whether the server ran out of hits.
  if (previous != null && previous.meta.hitsCount < limit) {
    return null;
  }

  return [
    '/search/attachments/infinite',
    query,
    pageIndex * limit,
    { limit },
  ] as const;
};
