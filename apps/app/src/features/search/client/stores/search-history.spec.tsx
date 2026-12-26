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

const history = (
  _id: string,
  keyword: string,
  lastSearchedAt = '2026-10-30T00:00:00.000Z',
): ISearchHistory => ({
  _id,
  keyword,
  lastSearchedAt: new Date(lastSearchedAt),
});

// Stub only the transport so the hook goes through the real search-history API module
const adapter = vi.fn<AxiosAdapter>();

const listRequests = (): unknown[] =>
  adapter.mock.calls.filter(([config]) => config.method === 'get');

// Resolves when the DELETE for the id succeeds; rejecting it fails that DELETE
type DeleteHandler = (id: string) => Promise<void>;

const succeedDelete: DeleteHandler = async () => {};

const respond = (
  list: ISearchHistory[],
  recorded?: ISearchHistory,
  onDelete: DeleteHandler = succeedDelete,
): void => {
  adapter.mockImplementation(async (config) => {
    if (config.method === 'delete') {
      await onDelete(config.url?.split('/').pop() ?? '');
    }
    return {
      data: JSON.stringify(
        config.method === 'post'
          ? { searchHistory: recorded }
          : config.method === 'delete'
            ? {}
            : { searchHistories: list },
      ),
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    };
  });
};

const deferred = (): {
  promise: Promise<void>;
  resolve: () => void;
  reject: (reason: Error) => void;
} => {
  let resolve: () => void = () => {};
  let reject: (reason: Error) => void = () => {};
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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

  describe('remove', () => {
    const ids = (list: ISearchHistory[] | undefined): string[] | undefined =>
      list?.map((h) => h._id);

    const renderLoaded = async (list: ISearchHistory[]) => {
      const rendered = renderHook(() => useSWRxSearchHistories(true), {
        wrapper,
      });
      await waitFor(() =>
        expect(rendered.result.current.data).toHaveLength(list.length),
      );
      return rendered;
    };

    // Newest first, as the server lists them
    const list = [
      history('a', 'alpha', '2026-10-30T03:00:00.000Z'),
      history('b', 'beta', '2026-10-30T02:00:00.000Z'),
      history('c', 'gamma', '2026-10-30T01:00:00.000Z'),
    ];

    it('removes the item from the list before the server responds', async () => {
      const pending = deferred();
      respond(list, undefined, () => pending.promise);
      const { result } = await renderLoaded(list);

      const removing = result.current.remove('b');

      await waitFor(() => expect(ids(result.current.data)).toEqual(['a', 'c']));
      pending.resolve();
      await expect(removing).resolves.toBeUndefined();
      expect(ids(result.current.data)).toEqual(['a', 'c']);
    });

    it('sends the delete for the item to the server', async () => {
      respond(list);
      const { result } = await renderLoaded(list);

      await result.current.remove('b');

      expect(
        adapter.mock.calls
          .filter(([config]) => config.method === 'delete')
          .map(([config]) => config.url),
      ).toEqual(['/_api/v3/search-history/b']);
    });

    it('puts the item back and rejects when the delete fails', async () => {
      const pending = deferred();
      respond(list, undefined, () => pending.promise);
      const { result } = await renderLoaded(list);

      const removing = result.current.remove('b');
      await waitFor(() => expect(ids(result.current.data)).toEqual(['a', 'c']));
      pending.reject(new Error('delete failed'));

      await expect(removing).rejects.toBeDefined();
      await waitFor(() =>
        expect(ids(result.current.data)).toEqual(['a', 'b', 'c']),
      );
      // A failed delete must not hide the whole list as a failed fetch does
      expect(result.current.error).toBeUndefined();
    });

    it('keeps an earlier delete that is still in flight when removing another item', async () => {
      const pendingA = deferred();
      const pendingB = deferred();
      respond(list, undefined, (id) =>
        id === 'a' ? pendingA.promise : pendingB.promise,
      );
      const { result } = await renderLoaded(list);

      const removingA = result.current.remove('a');
      await waitFor(() => expect(ids(result.current.data)).toEqual(['b', 'c']));
      const removingB = result.current.remove('b');

      await waitFor(() => expect(ids(result.current.data)).toEqual(['c']));
      pendingA.resolve();
      pendingB.resolve();
      await Promise.all([removingA, removingB]);
      expect(ids(result.current.data)).toEqual(['c']);
    });

    it('keeps the item removed when a recorded search lands while its delete is in flight', async () => {
      const pending = deferred();
      respond(
        list,
        history('d', 'delta', '2026-10-30T04:00:00.000Z'),
        () => pending.promise,
      );
      const { result } = await renderLoaded(list);

      const removing = result.current.remove('b');
      await waitFor(() => expect(ids(result.current.data)).toEqual(['a', 'c']));
      recordSearchHistory('delta');

      await waitFor(() =>
        expect(ids(result.current.data)).toEqual(['d', 'a', 'c']),
      );
      pending.resolve();
      await removing;
      expect(ids(result.current.data)).toEqual(['d', 'a', 'c']);
    });

    it('puts back only the item whose delete failed when a later delete fails', async () => {
      const pendingA = deferred();
      const pendingB = deferred();
      respond(list, undefined, (id) =>
        id === 'a' ? pendingA.promise : pendingB.promise,
      );
      const { result } = await renderLoaded(list);

      const removingA = result.current.remove('a');
      const removingB = result.current.remove('b');
      await waitFor(() => expect(ids(result.current.data)).toEqual(['c']));
      pendingA.resolve();
      await removingA;
      pendingB.reject(new Error('delete failed'));

      await expect(removingB).rejects.toBeDefined();
      expect(ids(result.current.data)).toEqual(['b', 'c']);
    });

    it('puts back the item whose delete failed when a later delete is still in flight', async () => {
      const pendingA = deferred();
      const pendingB = deferred();
      respond(list, undefined, (id) =>
        id === 'a' ? pendingA.promise : pendingB.promise,
      );
      const { result } = await renderLoaded(list);

      const removingA = result.current.remove('a');
      const removingB = result.current.remove('b');
      await waitFor(() => expect(ids(result.current.data)).toEqual(['c']));
      pendingA.reject(new Error('delete failed'));
      await expect(removingA).rejects.toBeDefined();
      pendingB.resolve();
      await removingB;

      expect(ids(result.current.data)).toEqual(['a', 'c']);
    });

    it('puts both items back in their order when two deletes fail one after the other', async () => {
      const pendingA = deferred();
      const pendingB = deferred();
      respond(list, undefined, (id) =>
        id === 'a' ? pendingA.promise : pendingB.promise,
      );
      const { result } = await renderLoaded(list);

      const removingA = result.current.remove('a');
      const removingB = result.current.remove('b');
      await waitFor(() => expect(ids(result.current.data)).toEqual(['c']));
      pendingA.reject(new Error('delete failed'));
      await expect(removingA).rejects.toBeDefined();
      pendingB.reject(new Error('delete failed'));
      await expect(removingB).rejects.toBeDefined();

      expect(ids(result.current.data)).toEqual(['a', 'b', 'c']);
    });

    it('puts a failed item back below a search recorded while its delete was in flight', async () => {
      const pending = deferred();
      respond(
        list,
        history('d', 'delta', '2026-10-30T04:00:00.000Z'),
        () => pending.promise,
      );
      const { result } = await renderLoaded(list);

      const removing = result.current.remove('b');
      recordSearchHistory('delta');
      await waitFor(() =>
        expect(ids(result.current.data)).toEqual(['d', 'a', 'c']),
      );
      pending.reject(new Error('delete failed'));
      await expect(removing).rejects.toBeDefined();

      expect(ids(result.current.data)).toEqual(['d', 'a', 'b', 'c']);
    });

    it('keeps the item removed when the list is refetched before its delete completes', async () => {
      const pending = deferred();
      respond(list, undefined, () => pending.promise);
      const { result } = await renderLoaded(list);

      const removing = result.current.remove('b');
      await waitFor(() => expect(ids(result.current.data)).toEqual(['a', 'c']));
      // The server answers the refetch before it handles the DELETE
      await result.current.mutate();
      pending.resolve();
      await removing;

      await waitFor(() => expect(ids(result.current.data)).toEqual(['a', 'c']));
    });

    it('keeps an earlier completed delete when removing another item', async () => {
      respond(list);
      const { result } = await renderLoaded(list);

      await result.current.remove('a');
      await result.current.remove('b');

      await waitFor(() => expect(ids(result.current.data)).toEqual(['c']));
    });
  });
});
