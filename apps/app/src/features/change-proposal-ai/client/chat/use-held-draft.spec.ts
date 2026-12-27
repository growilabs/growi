// @vitest-environment happy-dom

import type { ReactNode } from 'react';
import { createElement } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
// biome-ignore lint/style/noRestrictedImports: import only types
import type { AxiosResponse } from 'axios';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import * as apiv3Client from '~/client/util/apiv3-client';

import type {
  AiRecordState,
  ConfirmDraftRequest,
  HeldDraftView,
} from '../../interfaces';
import { useHeldDraft } from './use-held-draft';

vi.mock('~/client/util/apiv3-client');
const mockedGet = vi.spyOn(apiv3Client, 'apiv3Get');
const mockedPost = vi.spyOn(apiv3Client, 'apiv3Post');

// Assigned after creation: overrides passed to mock() would be proxied deeply.
const responseOf = <T>(data: T): AxiosResponse<T> =>
  Object.assign(mock<AxiosResponse<T>>(), { data });

const draftIn = (state: AiRecordState): HeldDraftView => ({
  id: 'd1',
  state,
  summary: 'Fix typos',
  reasons: ['narrower-read'],
  operations: [
    {
      key: 'k1',
      type: 'edit',
      isAiSuggestion: false,
      isPlacementSpecified: false,
      page: { id: 'pg1', path: '/a' },
      baseRevisionId: 'r1',
      proposedBody: 'body',
    },
  ],
  narrowerReadPages: [{ pageId: 'pg2', path: '/secret' }],
});

const request: ConfirmDraftRequest = {
  includeOperationKeys: ['k1'],
  acknowledgedNarrowerReads: { pageIds: ['pg2'] },
};

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    SWRConfig,
    { value: { dedupingInterval: 0, provider: () => new Map() } },
    children,
  );

const renderLoaded = async () => {
  const rendered = renderHook(() => useHeldDraft('d1'), { wrapper });
  await waitFor(() => {
    expect(rendered.result.current.data).toEqual({
      type: 'found',
      draft: draftIn('held'),
    });
  });
  return rendered;
};

const stateOf = (
  data: ReturnType<typeof useHeldDraft>['data'],
): AiRecordState | undefined =>
  data?.type === 'found' ? data.draft.state : undefined;

describe('useHeldDraft', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGet.mockResolvedValue(responseOf({ draft: draftIn('held') }));
  });

  it('reads the held draft', async () => {
    await renderLoaded();

    expect(mockedGet).toHaveBeenCalledWith('/change-proposal-ai/drafts/d1');
  });

  it('answers not-found for a draft the API does not show', async () => {
    mockedGet.mockRejectedValue([{ code: 'notfound', message: 'Not found' }]);

    const { result } = renderHook(() => useHeldDraft('d1'), { wrapper });

    await waitFor(() => {
      expect(result.current.data).toEqual({ type: 'not-found' });
    });
  });

  it('sends the confirm request, returns the created proposal and then refetches', async () => {
    mockedPost.mockResolvedValue(responseOf({ result: { proposalId: 'p1' } }));
    const { result } = await renderLoaded();
    mockedGet.mockResolvedValue(responseOf({ draft: draftIn('proposed') }));

    let outcome: Awaited<ReturnType<typeof result.current.confirm>> | undefined;
    await act(async () => {
      outcome = await result.current.confirm(request);
    });

    expect(mockedPost).toHaveBeenCalledWith(
      '/change-proposal-ai/drafts/d1/confirm',
      request,
    );
    expect(outcome).toEqual({ ok: true, value: { proposalId: 'p1' } });
    await waitFor(() => {
      expect(stateOf(result.current.data)).toBe('proposed');
    });
  });

  it('returns the new narrower pages of a reconfirmation and still refetches', async () => {
    const narrowerReadPages = [{ pageId: 'pg3', path: '/newer' }];
    mockedPost.mockRejectedValue([
      {
        code: 'needs_reconfirmation',
        message: 'New narrower reads were found',
        args: { narrowerReadPages },
      },
    ]);
    const { result } = await renderLoaded();
    const getCalls = mockedGet.mock.calls.length;

    let outcome: Awaited<ReturnType<typeof result.current.confirm>> | undefined;
    await act(async () => {
      outcome = await result.current.confirm(request);
    });

    expect(outcome).toEqual({
      ok: false,
      error: { code: 'needs_reconfirmation', narrowerReadPages },
    });
    await waitFor(() => {
      expect(mockedGet.mock.calls.length).toBeGreaterThan(getCalls);
    });
  });

  it('returns the operation key core refused', async () => {
    mockedPost.mockRejectedValue([
      {
        code: 'base_revision_changed',
        message: 'The page has changed',
        args: { operationKey: 'k1' },
      },
    ]);
    const { result } = await renderLoaded();

    let outcome: Awaited<ReturnType<typeof result.current.confirm>> | undefined;
    await act(async () => {
      outcome = await result.current.confirm(request);
    });

    expect(outcome).toEqual({
      ok: false,
      error: { code: 'base_revision_changed', operationKey: 'k1' },
    });
  });

  it('cancels the draft and then refetches', async () => {
    mockedPost.mockResolvedValue(responseOf({}));
    const { result } = await renderLoaded();
    mockedGet.mockResolvedValue(responseOf({ draft: draftIn('cancelled') }));

    let outcome: Awaited<ReturnType<typeof result.current.cancel>> | undefined;
    await act(async () => {
      outcome = await result.current.cancel();
    });

    expect(mockedPost).toHaveBeenCalledWith(
      '/change-proposal-ai/drafts/d1/cancel',
      {},
    );
    expect(outcome).toEqual({ ok: true, value: undefined });
    await waitFor(() => {
      expect(stateOf(result.current.data)).toBe('cancelled');
    });
  });
});
