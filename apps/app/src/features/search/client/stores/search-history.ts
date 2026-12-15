import { useCallback } from 'react';
import { type SWRResponseWithUtils, withUtils } from '@growi/core/dist/swr';
import useSWR from 'swr';

import { apiv3Delete } from '~/client/util/apiv3-client';
import type { ISearchHistory } from '~/features/search/interfaces/search-history';

import { getSearchHistories } from '../services/search-history-api';
import { SEARCH_HISTORIES_CACHE_KEY } from './search-history-cache-key';

export const SEARCH_HISTORY_DISPLAY_LIMIT = 10;

type SearchHistoriesUtils = {
  /** Optimistically removes the item; rolls back and rejects on failure. */
  remove(id: string): Promise<void>;
};

export const useSWRxSearchHistories = (
  isEnabled: boolean,
): SWRResponseWithUtils<SearchHistoriesUtils, ISearchHistory[], Error> => {
  const swrResponse = useSWR(
    isEnabled ? SEARCH_HISTORIES_CACHE_KEY : null,
    getSearchHistories,
    { revalidateOnMount: true },
  );
  const { mutate } = swrResponse;

  const remove = useCallback(
    async (id: string): Promise<void> => {
      await mutate(
        async () => {
          await apiv3Delete(`/search-history/${id}`);
          return undefined;
        },
        {
          // Base on what is on screen, not the committed snapshot (see research.md)
          optimisticData: (_committed, displayed) =>
            (displayed ?? []).filter((h) => h._id !== id),
          rollbackOnError: true,
          populateCache: false,
          revalidate: false,
        },
      );
    },
    [mutate],
  );

  return withUtils(swrResponse, { remove });
};
