import useSWRInfinite, { type SWRInfiniteResponse } from 'swr/infinite';

import { apiGet } from '~/client/util/apiv1-client';
import type { IFacetedSearchResult } from '~/interfaces/search';

import { getAttachmentSearchInfiniteKey } from '../utils/attachment-search-infinite-key';

type AttachmentSearchKey = NonNullable<
  ReturnType<typeof getAttachmentSearchInfiniteKey>
>;

export class AttachmentSearchIncompleteError extends Error {
  constructor() {
    super('The attachment search result is incomplete');
    this.name = 'AttachmentSearchIncompleteError';
  }
}

export const useSWRINFxAttachmentSearch = (
  query: string | null,
  limit: number,
): SWRInfiniteResponse<IFacetedSearchResult, Error> =>
  useSWRInfinite<IFacetedSearchResult, Error>(
    (pageIndex, previous: IFacetedSearchResult | null) =>
      getAttachmentSearchInfiniteKey(pageIndex, previous, query, limit),
    async ([
      ,
      sentQuery,
      offset,
      { limit: chunkSize },
    ]: AttachmentSearchKey) => {
      // The key head is only a cache namespace; the endpoint is apiv1 '/search'.
      const result = await apiGet<IFacetedSearchResult>('/search', {
        q: encodeURIComponent(sentQuery),
        facet: 'attachments',
        limit: chunkSize,
        offset,
      });

      // Throwing keeps SWR from caching the chunk, so a reload refetches it.
      if (result.meta.primaryResultIncomplete) {
        throw new AttachmentSearchIncompleteError();
      }
      return result;
    },
    {
      revalidateFirstPage: false,
      revalidateOnFocus: false,
    },
  );
