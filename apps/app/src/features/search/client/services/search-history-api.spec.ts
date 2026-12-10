// biome-ignore lint/style/noRestrictedImports: Type-only import from axios
import type { AxiosAdapter } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import axios from '~/utils/axios';

import { getSearchHistories } from './search-history-api';

// Stub only the transport so the response still goes through the client's response transformers
const adapter = vi.fn<AxiosAdapter>();

const respondWithJson = (body: unknown): void => {
  adapter.mockImplementation(async (config) => ({
    data: JSON.stringify(body),
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  }));
};

describe('getSearchHistories', () => {
  const originalAdapter = axios.defaults.adapter;

  beforeEach(() => {
    adapter.mockReset();
    axios.defaults.adapter = adapter;
  });

  afterEach(() => {
    axios.defaults.adapter = originalAdapter;
  });

  it('requests GET /_api/v3/search-history and returns the list', async () => {
    respondWithJson({
      searchHistories: [
        { _id: 'a', keyword: 'alpha', lastSearchedAt: '2026-10-30T00:00:00Z' },
      ],
    });

    const histories = await getSearchHistories();

    expect(adapter).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'get',
        url: '/_api/v3/search-history',
      }),
    );
    expect(histories).toEqual([
      {
        _id: 'a',
        keyword: 'alpha',
        lastSearchedAt: new Date('2026-10-30T00:00:00Z'),
      },
    ]);
  });

  it('keeps a keyword shaped like an ISO date as the original string', async () => {
    const keyword = '2024-10-30T00:00:00Z';
    respondWithJson({
      searchHistories: [
        { _id: 'a', keyword, lastSearchedAt: '2026-10-30T00:00:00Z' },
      ],
    });

    const [history] = await getSearchHistories();

    expect(history.keyword).toBe(keyword);
  });

  it('rejects when the API fails', async () => {
    adapter.mockRejectedValue(new Error('network down'));

    await expect(getSearchHistories()).rejects.toThrow();
  });
});
