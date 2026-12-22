// @vitest-environment happy-dom

import type { ReactNode } from 'react';
import { createElement, StrictMode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import * as apiv3Client from '~/client/util/apiv3-client';
import { mutateRecentlyUpdated } from '~/stores/page-listing';

import type { ProposalDecision } from './use-proposal-decision';
import { useProposalDecision } from './use-proposal-decision';
import { useSWRxChangeProposal } from './use-swrx-change-proposal';
import { mutateAllRevisionMarks } from './use-swrx-revision-marks';

vi.mock('~/client/util/apiv3-client');
vi.mock('~/stores/page-listing', () => ({ mutateRecentlyUpdated: vi.fn() }));
vi.mock('./use-swrx-revision-marks', () => ({
  mutateAllRevisionMarks: vi.fn(),
}));

const mockedApiv3Get = vi.spyOn(apiv3Client, 'apiv3Get');
const mockedApiv3Post = vi.spyOn(apiv3Client, 'apiv3Post');
const mockedApiv3Put = vi.spyOn(apiv3Client, 'apiv3Put');

type ApiResponse = Awaited<ReturnType<typeof apiv3Client.apiv3Post>>;

const buildResponse = (data: unknown): ApiResponse => ({
  data,
  status: 200,
  statusText: 'OK',
  headers: {},
  config: mock<ApiResponse['config']>(),
});

const REFUSAL = [{ message: 'no longer open', code: 'not_open' }];
// The real rejection of apiv3-client when no response arrived.
const NO_RESPONSE: readonly unknown[] = [];

const wrapper = ({ children }: { children?: ReactNode }) =>
  createElement(
    SWRConfig,
    {
      value: {
        dedupingInterval: 0,
        revalidateOnFocus: false,
        shouldRetryOnError: false,
      },
    },
    children,
  );

let sequence = 0;

// Mounts the detail fetch beside the hook, as the detail page does.
const open = async (id: string, options = { wrapper }) => {
  const rendered = renderHook(
    () => ({
      detail: useSWRxChangeProposal(id),
      decision: useProposalDecision(id),
    }),
    options,
  );
  await waitFor(() =>
    expect(rendered.result.current.detail.data).toBeDefined(),
  );
  return rendered;
};

const setup = async () => {
  sequence += 1;
  const proposalId = `decision-${sequence}`;
  const otherProposalId = `decision-${sequence}-other`;
  let rendered = await open(proposalId);
  mockedApiv3Get.mockClear();
  return {
    proposalId,
    otherProposalId,
    decision: () => rendered.result.current.decision,
    detail: () => rendered.result.current.detail,
    leave: () => rendered.unmount(),
    // The detail page mounts anew for each proposal.
    moveTo: async (id: string) => {
      rendered.unmount();
      rendered = await open(id);
    },
  };
};

const ACTIONS: ReadonlyArray<{
  name: string;
  action: 'decision' | 'per-page-notifications';
  run: (decision: ProposalDecision) => Promise<void>;
}> = [
  { name: 'approve', action: 'decision', run: (d) => d.approve(['k1']) },
  { name: 'skip', action: 'decision', run: (d) => d.skip(['k1']) },
  { name: 'discard', action: 'decision', run: (d) => d.discard() },
  {
    name: 'per-page notifications',
    action: 'per-page-notifications',
    run: (d) => d.setPerPageNotifications(false),
  },
];

const countSentRequests = (): number =>
  mockedApiv3Post.mock.calls.length + mockedApiv3Put.mock.calls.length;

describe('useProposalDecision', () => {
  beforeEach(() => {
    mockedApiv3Get.mockReset();
    mockedApiv3Get.mockImplementation(async (path) =>
      buildResponse({ proposal: { id: path } }),
    );
    mockedApiv3Post.mockReset();
    mockedApiv3Post.mockResolvedValue(buildResponse({}));
    mockedApiv3Put.mockReset();
    mockedApiv3Put.mockResolvedValue(buildResponse({}));
    vi.mocked(mutateRecentlyUpdated).mockReset();
    vi.mocked(mutateAllRevisionMarks).mockReset();
  });

  it('sends each action to the API of the shown proposal', async () => {
    const { proposalId, decision } = await setup();

    await act(() => decision().approve(['k1', 'k2']));
    await act(() => decision().approve('all'));
    await act(() => decision().skip(['k3']));
    await act(() => decision().discard());
    await act(() => decision().setPerPageNotifications(true));

    const base = `/change-proposals/${proposalId}`;
    expect(mockedApiv3Post.mock.calls).toEqual([
      [`${base}/approve`, { operationKeys: ['k1', 'k2'] }],
      [`${base}/approve`, {}],
      [`${base}/skip`, { operationKeys: ['k3'] }],
      [`${base}/discard`],
    ]);
    expect(mockedApiv3Put.mock.calls).toEqual([
      [`${base}/per-page-notifications`, { enabled: true }],
    ]);
  });

  describe('refresh after an action', () => {
    it.each(ACTIONS)('refetches the detail when core accepts $name', async ({
      run,
    }) => {
      const { proposalId, decision } = await setup();

      await act(() => run(decision()));

      expect(mockedApiv3Get.mock.calls.map(([path]) => path)).toEqual([
        `/change-proposals/${proposalId}`,
      ]);
      expect(decision().failure).toBeNull();
    });

    it.each(
      ACTIONS,
    )('refreshes Recent Changes and the marks only for an approve ($name)', async ({
      name,
      run,
    }) => {
      const { decision } = await setup();
      const times = name === 'approve' ? 1 : 0;

      await act(() => run(decision()));

      expect(mutateRecentlyUpdated).toHaveBeenCalledTimes(times);
      expect(mutateAllRevisionMarks).toHaveBeenCalledTimes(times);
    });

    it.each(
      ACTIONS,
    )('refetches the detail and keeps the reason when core refuses $name', async ({
      action,
      run,
    }) => {
      const { decision } = await setup();
      mockedApiv3Post.mockRejectedValue(REFUSAL);
      mockedApiv3Put.mockRejectedValue(REFUSAL);

      await act(() => run(decision()));

      expect(mockedApiv3Get).toHaveBeenCalledTimes(1);
      expect(decision().failure).toEqual({
        type: 'refused',
        action,
        reason: 'not-open',
      });
      expect(decision().isBusy).toBe(false);
    });

    it.each(
      ACTIONS,
    )('refetches the detail and says only that the outcome is unknown when $name gets no answer', async ({
      name,
      run,
    }) => {
      const { decision } = await setup();
      mockedApiv3Post.mockRejectedValue(NO_RESPONSE);
      mockedApiv3Put.mockRejectedValue(NO_RESPONSE);

      await act(() => run(decision()));

      expect(mockedApiv3Get).toHaveBeenCalledTimes(1);
      const times = name === 'approve' ? 1 : 0;
      expect(mutateRecentlyUpdated).toHaveBeenCalledTimes(times);
      expect(mutateAllRevisionMarks).toHaveBeenCalledTimes(times);
      expect(decision().failure).toEqual({ type: 'no-response' });
      expect(decision().isBusy).toBe(false);
    });
  });

  describe('one action at a time', () => {
    it('stays busy until the refetch has finished', async () => {
      const { decision } = await setup();
      const request = Promise.withResolvers<ApiResponse>();
      const refetch = Promise.withResolvers<ApiResponse>();
      mockedApiv3Post.mockReturnValue(request.promise);
      mockedApiv3Get.mockReturnValue(refetch.promise);

      expect(decision().isBusy).toBe(false);
      act(() => {
        decision().skip(['k1']);
      });
      expect(decision().isBusy).toBe(true);

      await act(async () => request.resolve(buildResponse({})));
      await waitFor(() => expect(mockedApiv3Get).toHaveBeenCalledTimes(1));
      expect(decision().isBusy).toBe(true);
      await act(() => decision().discard());
      expect(countSentRequests()).toBe(1);

      await act(async () =>
        refetch.resolve(buildResponse({ proposal: { id: 'x' } })),
      );
      await waitFor(() => expect(decision().isBusy).toBe(false));
    });

    it('ignores a second call made before the re-render', async () => {
      const { decision } = await setup();

      await act(async () => {
        const rendered = decision();
        await Promise.all([
          rendered.approve(['k1']),
          rendered.approve(['k1']),
          rendered.setPerPageNotifications(true),
        ]);
      });

      expect(countSentRequests()).toBe(1);
    });

    it('lets the running action finish and report after an ignored call', async () => {
      const { decision } = await setup();
      const request = Promise.withResolvers<ApiResponse>();
      mockedApiv3Post.mockReturnValue(request.promise);
      act(() => {
        decision().approve(['k1']);
      });

      await act(() => decision().skip(['k2']));
      expect(decision().isBusy).toBe(true);

      await act(async () => request.reject(REFUSAL));
      await waitFor(() => expect(decision().isBusy).toBe(false));
      expect(decision().failure).toEqual({
        type: 'refused',
        action: 'decision',
        reason: 'not-open',
      });
    });

    it('accepts the next action after a failure', async () => {
      const { decision } = await setup();
      mockedApiv3Post.mockRejectedValueOnce(NO_RESPONSE);

      await act(() => decision().approve(['k1']));
      await act(() => decision().approve(['k1']));

      expect(countSentRequests()).toBe(2);
      expect(decision().failure).toBeNull();
    });
  });

  describe('a failed refresh', () => {
    it.each([
      {
        name: 'the detail refetch fails',
        arrange: () => mockedApiv3Get.mockRejectedValue(NO_RESPONSE),
      },
      {
        name: 'the refresh itself rejects',
        arrange: () =>
          vi
            .mocked(mutateAllRevisionMarks)
            .mockRejectedValue(new Error('refresh failed')),
      },
    ])('leaves an accepted approve successful when $name', async ({
      arrange,
    }) => {
      const { decision } = await setup();
      arrange();

      await act(() =>
        expect(decision().approve('all')).resolves.toBeUndefined(),
      );

      expect(decision().failure).toBeNull();
      expect(decision().isBusy).toBe(false);
    });
  });

  it('reaches the new state although the first refetch fails', async () => {
    const { detail, decision } = await setup();
    mockedApiv3Get.mockResolvedValue(
      buildResponse({ proposal: { id: 'new state' } }),
    );
    mockedApiv3Get.mockRejectedValueOnce(NO_RESPONSE);

    await act(() => decision().approve(['k1']));

    expect(detail().data).toMatchObject({ proposal: { id: 'new state' } });
  });

  it('clears the last failure as soon as the next action starts', async () => {
    const { decision } = await setup();
    mockedApiv3Post.mockRejectedValue(REFUSAL);
    await act(() => decision().approve(['k1']));
    expect(decision().failure).not.toBeNull();
    const request = Promise.withResolvers<ApiResponse>();
    mockedApiv3Post.mockReturnValue(request.promise);

    act(() => {
      decision().approve(['k1']);
    });

    expect(decision().failure).toBeNull();
    await act(async () => request.resolve(buildResponse({})));
    await waitFor(() => expect(decision().isBusy).toBe(false));
  });

  describe('moving to another proposal', () => {
    it('drops the last failure, also after coming back', async () => {
      const { proposalId, otherProposalId, decision, moveTo } = await setup();
      mockedApiv3Post.mockRejectedValue(REFUSAL);
      await act(() => decision().approve(['k1']));
      expect(decision().failure).not.toBeNull();

      await moveTo(otherProposalId);
      expect(decision().failure).toBeNull();

      await moveTo(proposalId);
      expect(decision().failure).toBeNull();
    });

    it('is busy only on the proposal whose action is running', async () => {
      const { proposalId, otherProposalId, decision, moveTo } = await setup();
      const request = Promise.withResolvers<ApiResponse>();
      mockedApiv3Post.mockReturnValueOnce(request.promise);
      act(() => {
        decision().approve(['k1']);
      });

      await moveTo(otherProposalId);
      expect(decision().isBusy).toBe(false);
      await act(() => decision().skip(['k9']));
      expect(mockedApiv3Post).toHaveBeenLastCalledWith(
        `/change-proposals/${otherProposalId}/skip`,
        { operationKeys: ['k9'] },
      );
      expect(decision().isBusy).toBe(false);

      await moveTo(proposalId);
      expect(decision().isBusy).toBe(true);
      await act(() => decision().skip(['k1']));
      expect(countSentRequests()).toBe(2);

      await act(async () => request.resolve(buildResponse({})));
      await waitFor(() => expect(decision().isBusy).toBe(false));
    });

    it('stays busy on the new proposal when the first one finishes', async () => {
      const { otherProposalId, decision, moveTo } = await setup();
      const first = Promise.withResolvers<ApiResponse>();
      const second = Promise.withResolvers<ApiResponse>();
      mockedApiv3Post
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
      let running: Promise<void> = Promise.resolve();
      act(() => {
        running = decision().approve(['k1']);
      });
      await moveTo(otherProposalId);
      act(() => {
        decision().skip(['k9']);
      });

      await act(async () => {
        first.resolve(buildResponse({}));
        await running;
      });
      expect(decision().isBusy).toBe(true);

      await act(async () => second.resolve(buildResponse({})));
      await waitFor(() => expect(decision().isBusy).toBe(false));
    });

    it('shows a failure that arrives after moving only on its own proposal, on coming back', async () => {
      const { proposalId, otherProposalId, decision, moveTo } = await setup();
      const request = Promise.withResolvers<ApiResponse>();
      mockedApiv3Post.mockReturnValueOnce(request.promise);
      let running: Promise<void> = Promise.resolve();
      act(() => {
        running = decision().approve(['k1']);
      });
      await moveTo(otherProposalId);
      mockedApiv3Post.mockRejectedValueOnce(NO_RESPONSE);
      await act(() => decision().skip(['k9']));

      await act(async () => {
        request.reject(REFUSAL);
        await running;
      });
      expect(decision().failure).toEqual({ type: 'no-response' });

      await moveTo(proposalId);
      expect(decision().failure).toEqual({
        type: 'refused',
        action: 'decision',
        reason: 'not-open',
      });
      expect(decision().isBusy).toBe(false);
    });
  });

  describe('leaving the page while an action is running', () => {
    it('is still busy on return, then shows the refusal', async () => {
      const { proposalId, decision, moveTo } = await setup();
      const request = Promise.withResolvers<ApiResponse>();
      mockedApiv3Post.mockReturnValue(request.promise);
      act(() => {
        decision().approve(['k1']);
      });

      await moveTo(proposalId);
      expect(decision().isBusy).toBe(true);
      await act(() => decision().approve(['k1']));
      expect(countSentRequests()).toBe(1);

      await act(async () => request.reject(REFUSAL));
      await waitFor(() => expect(decision().isBusy).toBe(false));
      expect(decision().failure).toEqual({
        type: 'refused',
        action: 'decision',
        reason: 'not-open',
      });
    });

    it.each([
      { name: 'production', options: { wrapper } },
      {
        name: 'StrictMode',
        options: {
          wrapper: ({ children }: { children?: ReactNode }) =>
            createElement(StrictMode, null, wrapper({ children })),
        },
      },
    ])('has the new state and the outcome at once on return when it ended meanwhile ($name)', async ({
      options,
    }) => {
      const { proposalId, decision, leave } = await setup();
      const request = Promise.withResolvers<ApiResponse>();
      mockedApiv3Post.mockReturnValue(request.promise);
      let running: Promise<void> = Promise.resolve();
      act(() => {
        running = decision().approve(['k1']);
      });
      leave();
      mockedApiv3Get.mockResolvedValue(
        buildResponse({ proposal: { id: 'new state' } }),
      );
      request.reject(REFUSAL);
      await running;
      mockedApiv3Get.mockReturnValue(new Promise(() => {}));

      const { result } = await open(proposalId, options);

      expect(result.current.detail.data).toMatchObject({
        proposal: { id: 'new state' },
      });
      expect(result.current.decision.isBusy).toBe(false);
      expect(result.current.decision.failure).toMatchObject({
        type: 'refused',
      });
    });
  });
});
