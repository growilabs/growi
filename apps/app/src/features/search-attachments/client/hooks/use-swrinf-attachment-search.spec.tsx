// @vitest-environment happy-dom

import type { IPageHasId } from '@growi/core';
import { act, renderHook, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import { apiGet } from '~/client/util/apiv1-client';
import type {
  IFacetedSearchResult,
  IPageWithSearchMeta,
} from '~/interfaces/search';

import {
  AttachmentSearchIncompleteError,
  useSWRINFxAttachmentSearch,
} from './use-swrinf-attachment-search';

vi.mock('~/client/util/apiv1-client', () => ({ apiGet: vi.fn() }));

const LIMIT = 2;

const chunkOf = (
  pageIds: string[],
  overrides: { hitsCount?: number; primaryResultIncomplete?: boolean } = {},
): IFacetedSearchResult => ({
  data: pageIds.map((id) =>
    mock<IPageWithSearchMeta>({ data: mock<IPageHasId>({ _id: id }) }),
  ),
  meta: {
    facet: 'attachments',
    total: null,
    hitsCount: overrides.hitsCount ?? pageIds.length,
    primaryResultIncomplete: overrides.primaryResultIncomplete ?? false,
  },
});

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    {children}
  </SWRConfig>
);

describe('useSWRINFxAttachmentSearch', () => {
  beforeEach(() => {
    vi.mocked(apiGet).mockReset();
  });

  it('sends the query encoded exactly once, together with the attachments facet, limit and offset', async () => {
    vi.mocked(apiGet).mockResolvedValue(chunkOf(['p1']));

    const { result } = renderHook(
      () => useSWRINFxAttachmentSearch('a b&c 日本語', LIMIT),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toBeDefined());

    expect(apiGet).toHaveBeenCalledWith('/search', {
      q: encodeURIComponent('a b&c 日本語'),
      facet: 'attachments',
      limit: LIMIT,
      offset: 0,
    });
  });

  it('requests the next chunk at the following offset', async () => {
    vi.mocked(apiGet)
      .mockResolvedValueOnce(chunkOf(['p1', 'p2']))
      .mockResolvedValueOnce(chunkOf(['p3']));

    const { result } = renderHook(
      () => useSWRINFxAttachmentSearch('report', LIMIT),
      { wrapper },
    );
    await waitFor(() => expect(result.current.data).toHaveLength(1));

    await act(async () => {
      await result.current.setSize(2);
    });

    expect(vi.mocked(apiGet).mock.calls[1][1]).toMatchObject({ offset: LIMIT });
    expect(result.current.data).toHaveLength(2);
  });

  it('does not search when the query is null', async () => {
    renderHook(() => useSWRINFxAttachmentSearch(null, LIMIT), { wrapper });

    await act(async () => {});

    expect(apiGet).not.toHaveBeenCalled();
  });

  it('turns an incomplete response into an error and does not keep the chunk', async () => {
    vi.mocked(apiGet).mockResolvedValue(
      chunkOf([], { primaryResultIncomplete: true }),
    );

    const { result } = renderHook(
      () => useSWRINFxAttachmentSearch('report', LIMIT),
      { wrapper },
    );

    await waitFor(() => expect(result.current.error).toBeDefined());
    expect(result.current.error).toBeInstanceOf(
      AttachmentSearchIncompleteError,
    );
    expect(result.current.data).toBeUndefined();
  });

  it('fetches an incomplete chunk again on reload and keeps the complete one', async () => {
    vi.mocked(apiGet)
      .mockResolvedValueOnce(chunkOf([], { primaryResultIncomplete: true }))
      .mockResolvedValueOnce(chunkOf(['p1']));

    const { result } = renderHook(
      () => useSWRINFxAttachmentSearch('report', LIMIT),
      { wrapper },
    );
    await waitFor(() => expect(result.current.error).toBeDefined());

    await act(async () => {
      await result.current.setSize(result.current.size);
    });

    await waitFor(() => expect(result.current.data).toHaveLength(1));
    expect(result.current.data?.[0].data[0].data._id).toBe('p1');
    expect(result.current.error).toBeUndefined();
    expect(apiGet).toHaveBeenCalledTimes(2);
  });
});
