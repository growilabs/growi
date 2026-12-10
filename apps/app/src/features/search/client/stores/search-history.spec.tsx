// @vitest-environment happy-dom

import type { PropsWithChildren } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
// biome-ignore lint/style/noRestrictedImports: Type-only import from axios
import type { AxiosAdapter } from 'axios';
import { mutate, SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ISearchHistory } from '~/features/search/interfaces/search-history';
import axios from '~/utils/axios';

import { recordSearchHistory } from '../services/record-search-history';
import { useSWRxSearchHistories } from './search-history';
import { SEARCH_HISTORIES_CACHE_KEY } from './search-history-cache-key';

const history = (_id: string, keyword: string): ISearchHistory => ({
  _id,
  keyword,
  lastSearchedAt: new Date('2026-10-30T00:00:00.000Z'),
});

// Stub only the transport so the hook goes through the real search-history API module
const adapter = vi.fn<AxiosAdapter>();

const listRequests = (): unknown[] =>
  adapter.mock.calls.filter(([config]) => config.method === 'get');

const respond = (list: ISearchHistory[], recorded?: ISearchHistory): void => {
  adapter.mockImplementation(async (config) => ({
    data: JSON.stringify(
      config.method === 'post'
        ? { searchHistory: recorded }
        : { searchHistories: list },
    ),
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  }));
};

// Shares the default cache with recordSearchHistory's global mutate, and opts out of
// stale revalidation so a refetch on mount has to come from the hook itself
const wrapper = ({ children }: PropsWithChildren): JSX.Element => (
  <SWRConfig value={{ dedupingInterval: 0, revalidateIfStale: false }}>
    {children}
  </SWRConfig>
);

const clearCache = (): Promise<unknown> =>
  mutate(SEARCH_HISTORIES_CACHE_KEY, undefined, { revalidate: false });

describe('useSWRxSearchHistories', () => {
  const originalAdapter = axios.defaults.adapter;

  beforeEach(async () => {
    adapter.mockReset();
    axios.defaults.adapter = adapter;
    await clearCache();
  });

  afterEach(() => {
    axios.defaults.adapter = originalAdapter;
  });

  it('fetches the histories when enabled', async () => {
    respond([history('a', 'alpha'), history('b', 'beta')]);

    const { result } = renderHook(() => useSWRxSearchHistories(true), {
      wrapper,
    });

    await waitFor(() =>
      expect(result.current.data).toEqual([
        history('a', 'alpha'),
        history('b', 'beta'),
      ]),
    );
  });

  it('keeps a keyword shaped like an ISO date as a string', async () => {
    const keyword = '2024-10-30T00:00:00Z';
    respond([history('a', keyword)]);

    const { result } = renderHook(() => useSWRxSearchHistories(true), {
      wrapper,
    });

    await waitFor(() =>
      expect(result.current.data?.[0]?.keyword).toBe(keyword),
    );
  });

  it('does not request the histories when disabled', async () => {
    respond([history('a', 'alpha')]);

    const { result } = renderHook(() => useSWRxSearchHistories(false), {
      wrapper,
    });

    // Let any pending fetch settle before asserting it never happened
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listRequests()).toHaveLength(0);
    expect(result.current.data).toBeUndefined();
    expect(result.current.error).toBeUndefined();
  });

  it('refetches the latest histories on every mount', async () => {
    respond([history('a', 'alpha')]);
    const first = renderHook(() => useSWRxSearchHistories(true), { wrapper });
    await waitFor(() =>
      expect(first.result.current.data).toEqual([history('a', 'alpha')]),
    );
    first.unmount();

    respond([history('b', 'beta'), history('a', 'alpha')]);
    const second = renderHook(() => useSWRxSearchHistories(true), { wrapper });

    await waitFor(() =>
      expect(second.result.current.data).toEqual([
        history('b', 'beta'),
        history('a', 'alpha'),
      ]),
    );
  });

  it('shows a recorded search at the top of the list', async () => {
    respond(
      [history('a', 'alpha'), history('b', 'beta')],
      history('b', 'beta'),
    );
    const { result } = renderHook(() => useSWRxSearchHistories(true), {
      wrapper,
    });
    await waitFor(() => expect(result.current.data).toHaveLength(2));

    recordSearchHistory('beta');

    await waitFor(() =>
      expect(result.current.data?.map((h) => h._id)).toEqual(['b', 'a']),
    );
  });
});
