import { useCallback } from 'react';
import { type SWRResponseWithUtils, withUtils } from '@growi/core/dist/swr';
import useSWR from 'swr';

import { apiv3Delete } from '~/client/util/apiv3-client';
import type { ISearchHistory } from '~/features/search/interfaces/search-history';

import { getSearchHistories } from '../services/search-history-api';
import { removeHistory, restoreHistory } from '../utils/search-history-list';
import { SEARCH_HISTORIES_CACHE_KEY } from './search-history-cache-key';

export const SEARCH_HISTORY_DISPLAY_LIMIT = 10;

type SearchHistoriesUtils = {
  /** Removes the item at once; puts it back and rejects on failure. */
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

  // Plain mutates instead of optimisticData, so other updates of the list keep the removal
  // and a failure puts back only this item (see research.md)
  const remove = useCallback(
    async (id: string): Promise<void> => {
      const removal: { removed: ISearchHistory | null } = { removed: null };
      await mutate(
        (current) => {
          const result = removeHistory(current, id);
          removal.removed = result.removed;
          return result.histories;
        },
        { revalidate: false },
      );
      try {
        await apiv3Delete(`/search-history/${id}`);
      } catch (err) {
        const { removed } = removal;
        if (removed != null) {
          await mutate((current) => restoreHistory(current, removed), {
            revalidate: false,
          });
        }
        throw err;
      }
      // A refetch answered before the DELETE may have brought the item back
      await mutate((current) => removeHistory(current, id).histories, {
        revalidate: false,
      });
    },
    [mutate],
  );

  return withUtils(swrResponse, { remove });
};
