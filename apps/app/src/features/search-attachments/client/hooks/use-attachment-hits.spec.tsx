// @vitest-environment happy-dom

import { act, renderHook, waitFor } from '@testing-library/react';
import { mock } from 'vitest-mock-extended';

import { apiv3Get } from '~/client/util/apiv3-client';

import type { IAttachmentHit } from '../../interfaces/attachment-search';
import type { AttachmentHitsContext, AttachmentHitsState } from '../interfaces';
import {
  refreshAttachmentHits,
  useAttachmentHits,
} from './use-attachment-hits';

vi.mock('~/client/util/apiv3-client', () => ({ apiv3Get: vi.fn() }));

// refreshAttachmentHits works on SWR's global cache, so the hooks run without a
// per-test SWRConfig provider; each test uses its own query to keep keys apart.
let queryCount = 0;
const nextQuery = (base = 'report'): string => {
  queryCount += 1;
  return `${base} ${queryCount}`;
};

const hit = (pageId: string, attachmentId: string): IAttachmentHit => ({
  attachmentId,
  pageId,
  fileName: `${attachmentId}.pdf`,
  originalName: `${attachmentId}.pdf`,
  fileFormat: 'application/pdf',
  fileSize: 100,
  snippets: [{ text: 'match', highlighted: true }],
  pageNumber: 1,
  label: null,
});

type Enrichments = Record<string, { attachmentHits?: IAttachmentHit[] }>;
type ApiResponse = Awaited<ReturnType<typeof apiv3Get>>;

const responseOf = (enrichments: Enrichments): ApiResponse => {
  const response = mock<ApiResponse>();
  response.data = { enrichments };
  return response;
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

// apiv3Get throws the `errors` array of the response body
const apiErrors = (code?: string) => [
  code == null ? { message: 'failed' } : { message: 'failed', code },
];

const contextOf = (
  query: string,
  groups: readonly (readonly string[])[],
): AttachmentHitsContext => ({
  query,
  groupOf: new Map(groups.flatMap((group) => group.map((id) => [id, group]))),
});

const loadedHits = (state: AttachmentHitsState) =>
  state.status === 'loaded' ? state.hits : undefined;

const pageIdsParam = (callIndex: number): unknown =>
  (vi.mocked(apiv3Get).mock.calls[callIndex][1] as { pageIds: string }).pageIds;

describe('useAttachmentHits', () => {
  beforeEach(() => {
    vi.mocked(apiv3Get).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('is unavailable without a request when the page belongs to no group', async () => {
    const context = contextOf(nextQuery(), [['p1', 'p2']]);

    const { result } = renderHook(() => useAttachmentHits(context, 'p9'));

    expect(result.current).toEqual({ status: 'unavailable' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(apiv3Get).not.toHaveBeenCalled();
  });

  it('is loading until the group arrives, then returns the hits of the page', async () => {
    const query = nextQuery();
    const context = contextOf(query, [['p1', 'p2']]);
    const pending = deferred<ApiResponse>();
    vi.mocked(apiv3Get).mockReturnValue(pending.promise);

    const { result } = renderHook(() => useAttachmentHits(context, 'p2'));

    expect(result.current).toEqual({ status: 'loading' });

    await act(async () => {
      pending.resolve(
        responseOf({
          p1: { attachmentHits: [hit('p1', 'a1')] },
          p2: { attachmentHits: [hit('p2', 'a2'), hit('p2', 'a3')] },
        }),
      );
      await pending.promise;
    });

    await waitFor(() =>
      expect(loadedHits(result.current)).toEqual([
        hit('p2', 'a2'),
        hit('p2', 'a3'),
      ]),
    );
    expect(apiv3Get).toHaveBeenCalledWith('/search/attachments', {
      q: query,
      pageIds: 'p1,p2',
    });
  });

  it('returns no hits for a page of the group the response has nothing for', async () => {
    const context = contextOf(nextQuery(), [['p1', 'p2']]);
    vi.mocked(apiv3Get).mockResolvedValue(
      responseOf({ p1: { attachmentHits: [hit('p1', 'a1')] }, p2: {} }),
    );

    const { result: p2 } = renderHook(() => useAttachmentHits(context, 'p2'));

    await waitFor(() => expect(loadedHits(p2.current)).toEqual([]));
  });

  it('sends the query as it is, without encoding it', async () => {
    const query = nextQuery('"見積 書" a&b=c %20');
    const context = contextOf(query, [['p1']]);
    vi.mocked(apiv3Get).mockResolvedValue(responseOf({}));

    const { result } = renderHook(() => useAttachmentHits(context, 'p1'));

    await waitFor(() => expect(loadedHits(result.current)).toEqual([]));
    expect(apiv3Get).toHaveBeenCalledWith('/search/attachments', {
      q: query,
      pageIds: 'p1',
    });
  });

  it('sends one request for two rows of the same group', async () => {
    const context = contextOf(nextQuery(), [['p1', 'p2']]);
    vi.mocked(apiv3Get).mockResolvedValue(
      responseOf({
        p1: { attachmentHits: [hit('p1', 'a1')] },
        p2: { attachmentHits: [hit('p2', 'a2')] },
      }),
    );

    const { result } = renderHook(() => ({
      first: useAttachmentHits(context, 'p1'),
      second: useAttachmentHits(context, 'p2'),
    }));

    await waitFor(() => {
      expect(loadedHits(result.current.first)).toEqual([hit('p1', 'a1')]);
      expect(loadedHits(result.current.second)).toEqual([hit('p2', 'a2')]);
    });
    expect(apiv3Get).toHaveBeenCalledTimes(1);
  });

  it('sends one request per group', async () => {
    const context = contextOf(nextQuery(), [['p1'], ['p2']]);
    vi.mocked(apiv3Get).mockResolvedValue(responseOf({}));

    const { result } = renderHook(() => ({
      first: useAttachmentHits(context, 'p1'),
      second: useAttachmentHits(context, 'p2'),
    }));

    await waitFor(() => {
      expect(result.current.first.status).toBe('loaded');
      expect(result.current.second.status).toBe('loaded');
    });
    expect(apiv3Get).toHaveBeenCalledTimes(2);
    expect([pageIdsParam(0), pageIdsParam(1)].sort()).toEqual(['p1', 'p2']);
  });

  it('fails on a 500 without retrying by itself, and refetches the group on retry', async () => {
    // Fake timers from the start, so that a retry SWR schedules on its own
    // (errorRetryInterval) would fire when time is advanced below
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const context = contextOf(nextQuery(), [['p1', 'p2']]);
    vi.mocked(apiv3Get).mockRejectedValueOnce(apiErrors());

    const { result } = renderHook(() => useAttachmentHits(context, 'p1'));

    await waitFor(() => expect(result.current.status).toBe('failed'));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    vi.useRealTimers();
    expect(result.current.status).toBe('failed');
    expect(apiv3Get).toHaveBeenCalledTimes(1);

    vi.mocked(apiv3Get).mockResolvedValueOnce(
      responseOf({ p1: { attachmentHits: [hit('p1', 'a1')] } }),
    );
    const failed = result.current;
    act(() => {
      if (failed.status === 'failed') failed.retry();
    });

    await waitFor(() =>
      expect(loadedHits(result.current)).toEqual([hit('p1', 'a1')]),
    );
    expect(apiv3Get).toHaveBeenCalledTimes(2);
    expect(pageIdsParam(1)).toBe('p1,p2');
  });

  it('is unavailable on a 503 feature_disabled', async () => {
    const context = contextOf(nextQuery(), [['p1']]);
    vi.mocked(apiv3Get).mockRejectedValue(apiErrors('feature_disabled'));

    const { result } = renderHook(() => useAttachmentHits(context, 'p1'));

    await waitFor(() =>
      expect(result.current).toEqual({ status: 'unavailable' }),
    );
    expect(apiv3Get).toHaveBeenCalledTimes(1);
  });

  it('does not refetch a loaded group when a row of it is rendered again', async () => {
    const context = contextOf(nextQuery(), [['p1', 'p2']]);
    vi.mocked(apiv3Get).mockResolvedValue(
      responseOf({ p1: { attachmentHits: [hit('p1', 'a1')] } }),
    );

    const first = renderHook(() => useAttachmentHits(context, 'p1'));
    await waitFor(() => expect(first.result.current.status).toBe('loaded'));
    first.unmount();

    const again = renderHook(() => useAttachmentHits(context, 'p1'));
    expect(loadedHits(again.result.current)).toEqual([hit('p1', 'a1')]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(apiv3Get).toHaveBeenCalledTimes(1);
  });

  it('does not use the response of the previous query after the query changes', async () => {
    const oldQuery = nextQuery();
    const newQuery = nextQuery();
    const oldResponse = deferred<ApiResponse>();
    const newResponse = deferred<ApiResponse>();
    vi.mocked(apiv3Get).mockImplementation((_path, params) =>
      (params as { q: string }).q === oldQuery
        ? oldResponse.promise
        : newResponse.promise,
    );

    const { result, rerender } = renderHook(
      ({ query }) => useAttachmentHits(contextOf(query, [['p1']]), 'p1'),
      { initialProps: { query: oldQuery } },
    );
    rerender({ query: newQuery });
    await waitFor(() => expect(apiv3Get).toHaveBeenCalledTimes(2));

    await act(async () => {
      oldResponse.resolve(
        responseOf({ p1: { attachmentHits: [hit('p1', 'old')] } }),
      );
      await oldResponse.promise;
    });
    expect(result.current).toEqual({ status: 'loading' });

    await act(async () => {
      newResponse.resolve(
        responseOf({ p1: { attachmentHits: [hit('p1', 'new')] } }),
      );
      await newResponse.promise;
    });
    await waitFor(() =>
      expect(loadedHits(result.current)).toEqual([hit('p1', 'new')]),
    );
  });
});

describe('refreshAttachmentHits', () => {
  beforeEach(() => {
    vi.mocked(apiv3Get).mockReset();
  });

  it('refetches the rendered group and drops the cached value of a group not rendered', async () => {
    const context = contextOf(nextQuery(), [['p1'], ['p2']]);
    let version = 'v1';
    vi.mocked(apiv3Get).mockImplementation((_path, params) => {
      const pageId = (params as { pageIds: string }).pageIds;
      return Promise.resolve(
        responseOf({ [pageId]: { attachmentHits: [hit(pageId, version)] } }),
      );
    });

    const shown = renderHook(() => useAttachmentHits(context, 'p1'));
    const hidden = renderHook(() => useAttachmentHits(context, 'p2'));
    await waitFor(() => {
      expect(loadedHits(shown.result.current)).toEqual([hit('p1', 'v1')]);
      expect(loadedHits(hidden.result.current)).toEqual([hit('p2', 'v1')]);
    });
    hidden.unmount();
    expect(apiv3Get).toHaveBeenCalledTimes(2);

    version = 'v2';
    await act(async () => {
      await refreshAttachmentHits();
    });

    await waitFor(() =>
      expect(loadedHits(shown.result.current)).toEqual([hit('p1', 'v2')]),
    );
    expect(apiv3Get).toHaveBeenCalledTimes(3);

    const shownAgain = renderHook(() => useAttachmentHits(context, 'p2'));
    expect(shownAgain.result.current).toEqual({ status: 'loading' });
    await waitFor(() =>
      expect(loadedHits(shownAgain.result.current)).toEqual([hit('p2', 'v2')]),
    );
    expect(apiv3Get).toHaveBeenCalledTimes(4);
  });

  it('shows the rendered group as loading while it is refetched', async () => {
    const context = contextOf(nextQuery(), [['p1']]);
    vi.mocked(apiv3Get).mockResolvedValueOnce(
      responseOf({ p1: { attachmentHits: [hit('p1', 'a1')] } }),
    );

    const { result } = renderHook(() => useAttachmentHits(context, 'p1'));
    await waitFor(() => expect(result.current.status).toBe('loaded'));

    const pending = deferred<ApiResponse>();
    vi.mocked(apiv3Get).mockReturnValueOnce(pending.promise);
    act(() => {
      void refreshAttachmentHits();
    });

    await waitFor(() => expect(result.current).toEqual({ status: 'loading' }));
    await act(async () => {
      pending.resolve(responseOf({}));
      await pending.promise;
    });
    await waitFor(() => expect(loadedHits(result.current)).toEqual([]));
  });
});
