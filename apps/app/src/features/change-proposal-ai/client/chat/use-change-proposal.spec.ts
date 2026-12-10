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
  ApplyResult,
  ChangeProposalView,
  OperationStatus,
  RevertResult,
} from '~/features/change-proposal/interfaces';

import { useChangeProposal } from './use-change-proposal';

vi.mock('~/client/util/apiv3-client');
const mockedGet = vi.spyOn(apiv3Client, 'apiv3Get');
const mockedPost = vi.spyOn(apiv3Client, 'apiv3Post');
const mockedPut = vi.spyOn(apiv3Client, 'apiv3Put');

// Assigned after creation: overrides passed to mock() would be proxied deeply.
const responseOf = <T>(data: T): AxiosResponse<T> =>
  Object.assign(mock<AxiosResponse<T>>(), { data });

const proposalWith = (status: OperationStatus): ChangeProposalView => ({
  id: 'p1',
  requester: { id: 'u1', username: 'alice', name: 'Alice' },
  entry: 'ai-chat',
  createdAt: '2026-12-01T00:00:00.000Z',
  status: 'pending',
  isRequester: true,
  viewerRole: 'requester',
  operations: [{ key: 'k1', type: 'edit', status }],
});

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    SWRConfig,
    { value: { dedupingInterval: 0, provider: () => new Map() } },
    children,
  );

const renderLoaded = async () => {
  const rendered = renderHook(() => useChangeProposal('p1'), { wrapper });
  await waitFor(() => {
    expect(rendered.result.current.data).toEqual({
      type: 'found',
      proposal: proposalWith('pending'),
    });
  });
  return rendered;
};

const statusOf = (
  data: ReturnType<typeof useChangeProposal>['data'],
): OperationStatus | undefined =>
  data?.type === 'found' ? data.proposal.operations[0].status : undefined;

describe('useChangeProposal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGet.mockResolvedValue(
      responseOf({ proposal: proposalWith('pending') }),
    );
  });

  it('reads the proposal from core', async () => {
    await renderLoaded();

    expect(mockedGet).toHaveBeenCalledWith('/change-proposals/p1');
  });

  it('answers not-found for a proposal core does not show', async () => {
    mockedGet.mockRejectedValue([{ code: 'notfound', message: 'Not found' }]);

    const { result } = renderHook(() => useChangeProposal('p1'), { wrapper });

    await waitFor(() => {
      expect(result.current.data).toEqual({ type: 'not-found' });
    });
  });

  it('returns the apply result of an approval and then shows the refetched state', async () => {
    const applyResult: ApplyResult = {
      type: 'done',
      results: [{ key: 'k1', status: 'applied' }],
    };
    mockedPost.mockResolvedValue(responseOf({ result: applyResult }));
    const { result } = await renderLoaded();
    mockedGet.mockResolvedValue(
      responseOf({ proposal: proposalWith('applied') }),
    );

    let outcome: Awaited<ReturnType<typeof result.current.approve>> | undefined;
    await act(async () => {
      outcome = await result.current.approve(['k1']);
    });

    expect(mockedPost).toHaveBeenCalledWith('/change-proposals/p1/approve', {
      operationKeys: ['k1'],
    });
    expect(outcome).toEqual({ ok: true, value: applyResult });
    await waitFor(() => {
      expect(statusOf(result.current.data)).toBe('applied');
    });
  });

  it('approves every pending operation when no keys are given', async () => {
    mockedPost.mockResolvedValue(
      responseOf({ result: { type: 'done', results: [] } }),
    );
    const { result } = await renderLoaded();

    await act(async () => {
      await result.current.approve();
    });

    expect(mockedPost).toHaveBeenCalledWith('/change-proposals/p1/approve', {});
  });

  it('returns the code of a refused request and still refetches', async () => {
    mockedPost.mockRejectedValue([
      { code: 'not_open', message: 'The proposal is no longer open' },
    ]);
    const { result } = await renderLoaded();
    mockedGet.mockResolvedValue(
      responseOf({ proposal: proposalWith('skipped') }),
    );

    let outcome: Awaited<ReturnType<typeof result.current.skip>> | undefined;
    await act(async () => {
      outcome = await result.current.skip(['k1']);
    });

    expect(mockedPost).toHaveBeenCalledWith('/change-proposals/p1/skip', {
      operationKeys: ['k1'],
    });
    expect(outcome).toEqual({ ok: false, error: { code: 'not_open' } });
    await waitFor(() => {
      expect(statusOf(result.current.data)).toBe('skipped');
    });
  });

  it('discards the proposal and then refetches', async () => {
    mockedPost.mockResolvedValue(responseOf({}));
    const { result } = await renderLoaded();
    mockedGet.mockResolvedValue(
      responseOf({ proposal: proposalWith('skipped') }),
    );

    await act(async () => {
      await result.current.discard();
    });

    expect(mockedPost).toHaveBeenCalledWith('/change-proposals/p1/discard', {});
    await waitFor(() => {
      expect(statusOf(result.current.data)).toBe('skipped');
    });
  });

  it('returns the revert result and then refetches', async () => {
    const revertResult: RevertResult = {
      operations: [{ key: 'k1', outcome: 'reverted' }],
    };
    mockedPost.mockResolvedValue(responseOf({ result: revertResult }));
    const { result } = await renderLoaded();
    mockedGet.mockResolvedValue(
      responseOf({ proposal: proposalWith('reverted') }),
    );

    let outcome: Awaited<ReturnType<typeof result.current.revert>> | undefined;
    await act(async () => {
      outcome = await result.current.revert(['k1']);
    });

    expect(mockedPost).toHaveBeenCalledWith('/change-proposals/p1/revert', {
      operationKeys: ['k1'],
    });
    expect(outcome).toEqual({ ok: true, value: revertResult });
    await waitFor(() => {
      expect(statusOf(result.current.data)).toBe('reverted');
    });
  });

  it('changes the per-page notification switch and then refetches', async () => {
    mockedPut.mockResolvedValue(responseOf({}));
    const { result } = await renderLoaded();
    const getCalls = mockedGet.mock.calls.length;

    let outcome:
      | Awaited<ReturnType<typeof result.current.setPerPageNotifications>>
      | undefined;
    await act(async () => {
      outcome = await result.current.setPerPageNotifications(false);
    });

    expect(mockedPut).toHaveBeenCalledWith(
      '/change-proposals/p1/per-page-notifications',
      { enabled: false },
    );
    expect(outcome).toEqual({ ok: true, value: undefined });
    await waitFor(() => {
      expect(mockedGet.mock.calls.length).toBeGreaterThan(getCalls);
    });
  });

  it('reports a request in flight until it settles', async () => {
    let resolvePost: (value: AxiosResponse<unknown>) => void = () => {};
    mockedPost.mockReturnValue(
      new Promise((resolve) => {
        resolvePost = resolve;
      }),
    );
    const { result } = await renderLoaded();
    expect(result.current.isMutating).toBe(false);

    let pending: Promise<unknown> = Promise.resolve();
    act(() => {
      pending = result.current.discard();
    });
    await waitFor(() => {
      expect(result.current.isMutating).toBe(true);
    });

    await act(async () => {
      resolvePost(responseOf({}));
      await pending;
    });
    expect(result.current.isMutating).toBe(false);
  });
});
