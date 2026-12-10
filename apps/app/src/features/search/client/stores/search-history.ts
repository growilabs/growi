import useSWR, { type SWRResponse } from 'swr';

import type { ISearchHistory } from '~/features/search/interfaces/search-history';

import { getSearchHistories } from '../services/search-history-api';
import { SEARCH_HISTORIES_CACHE_KEY } from './search-history-cache-key';

export const SEARCH_HISTORY_DISPLAY_LIMIT = 10;

export const useSWRxSearchHistories = (
  isEnabled: boolean,
): SWRResponse<ISearchHistory[], Error> =>
  useSWR(isEnabled ? SEARCH_HISTORIES_CACHE_KEY : null, getSearchHistories, {
    revalidateOnMount: true,
  });
