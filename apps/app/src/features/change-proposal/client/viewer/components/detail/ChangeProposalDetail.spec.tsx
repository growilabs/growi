// @vitest-environment happy-dom

import type { ComponentType, JSX } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { format } from 'date-fns/format';
import { getDefaultStore, Provider } from 'jotai';
import type { SWRResponse } from 'swr';

import { aiEnabledAtom } from '~/states/server-configurations';

import type {
  ChangeProposalView,
  OperationView,
  RevertResult,
} from '../../../../interfaces';
import {
  buildProposalHref,
  OPERATION_STATUS_LABEL_KEYS,
  PROPOSAL_STATUS_LABEL_KEYS,
} from '../../../shared';
import { ENTRY_LABEL_KEYS } from '../../domain';
import {
  refreshAfterPageChange,
  revertOperations,
} from '../../stores/proposal-actions';
import { useRevertProgress } from '../../stores/use-revert-progress';
import type { ChangeProposalFetchResult } from '../../stores/use-swrx-change-proposal';
import { useSWRxChangeProposal } from '../../stores/use-swrx-change-proposal';
import { REQUESTER_ACTION_SLOTS } from '../requester-action-slots';
import type { RequesterOnlySectionProps } from '../requester-only-sections';
import { ChangeProposalDetail } from './ChangeProposalDetail';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../../stores/use-swrx-change-proposal', () => ({
  useSWRxChangeProposal: vi.fn(),
}));

vi.mock('../OperationDiff', () => ({
  OperationDiff: () => null,
}));

vi.mock('~/states/context', () => ({
  useIsGuestUser: () => false,
  useIsReadOnlyUser: () => false,
}));

vi.mock('../../stores/proposal-actions', () => ({
  revertOperations: vi.fn(),
  refreshAfterPageChange: vi.fn(),
  sendRevertRequest: vi.fn(),
}));

vi.mock('../../stores/use-revert-progress', () => ({
  useRevertProgress: vi.fn(),
}));

vi.mock('~/features/change-proposal-ai/client/record/use-ai-record', () => ({
  useAiRecord: () => ({
    data: {
      type: 'found',
      record: {
        proposalId: 'proposal-1',
        summary: 'AI summary text',
        modelLabel: 'Model X',
        thread: { id: 't1', isDeleted: true },
        readPages: [],
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    },
  }),
}));

const requesterOnlyMocks = vi.hoisted(() => {
  const sections: Record<string, unknown> = {};
  return { loader: vi.fn(), sections };
});

vi.mock('../requester-only-sections', () => ({
  REQUESTER_ONLY_SECTIONS: requesterOnlyMocks.sections,
}));

const DATE_FORMAT = 'yyyy/MM/dd HH:mm:ss';

const createOperation = (key: string): OperationView => ({
  key,
  type: 'edit',
  status: 'applied',
  page: { id: `page-${key}`, path: `/path/${key}` },
  baseRevisionId: 'rev-base',
  resultRevisionId: 'rev-result',
});

const createProposal = (
  overrides: Partial<ChangeProposalView> = {},
): ChangeProposalView => ({
  id: 'proposal-1',
  requester: { id: 'user-1', username: 'alice', name: 'Alice Smith' },
  entry: 'ai-chat',
  modelLabel: 'model-x',
  createdAt: '2026-03-04T05:06:07.000Z',
  lastAppliedAt: '2026-03-05T08:09:10.000Z',
  status: 'applied',
  isRequester: false,
  viewerRole: 'other',
  operations: [createOperation('op-a'), createOperation('op-b')],
  ...overrides,
});

const mockFetch = (
  response: Partial<SWRResponse<ChangeProposalFetchResult, Error>>,
): void => {
  vi.mocked(useSWRxChangeProposal).mockReturnValue({
    data: undefined,
    error: undefined,
    isLoading: false,
    isValidating: false,
    mutate: vi.fn(),
    ...response,
  });
};

const mockFound = (proposal: ChangeProposalView): void =>
  mockFetch({ data: { type: 'found', proposal } });

describe('ChangeProposalDetail', () => {
  describe('remaining operations', () => {
    beforeEach(() => {
      vi.mocked(useSWRxChangeProposal).mockReset();
    });

    it('lists operations that were not applied for the requester', () => {
      mockFound(
        createProposal({
          isRequester: true,
          viewerRole: 'requester',
          operations: [
            { key: 'f', type: 'edit', status: 'failed', path: '/failed-path' },
          ],
        }),
      );
      render(<ChangeProposalDetail proposalId="proposal-1" />);
      expect(
        screen.getByText('change_proposal_viewer.remaining_operations.title'),
      ).toBeTruthy();
    });

    it('does not list them for a non-requester', () => {
      mockFound(
        createProposal({
          operations: [
            { key: 'f', type: 'edit', status: 'failed', path: '/failed-path' },
          ],
        }),
      );
      render(<ChangeProposalDetail proposalId="proposal-1" />);
      expect(
        screen.queryByText('change_proposal_viewer.remaining_operations.title'),
      ).toBeNull();
    });
  });

  beforeEach(() => {
    vi.mocked(useSWRxChangeProposal).mockReset();
  });

  it('fetches the proposal with the given id', () => {
    mockFound(createProposal());
    render(<ChangeProposalDetail proposalId="proposal-1" />);
    expect(useSWRxChangeProposal).toHaveBeenCalledWith('proposal-1');
  });

  it('shows the header fields of a found proposal', () => {
    const proposal = createProposal();
    mockFound(proposal);
    render(<ChangeProposalDetail proposalId="proposal-1" />);

    expect(screen.getByText(/Alice Smith/)).toBeTruthy();
    expect(screen.getByText(ENTRY_LABEL_KEYS['ai-chat'])).toBeTruthy();
    expect(screen.getByText('model-x')).toBeTruthy();
    expect(
      screen.getByText(format(new Date(proposal.createdAt), DATE_FORMAT)),
    ).toBeTruthy();
    expect(
      screen.getByText(PROPOSAL_STATUS_LABEL_KEYS[proposal.status]),
    ).toBeTruthy();
  });

  it('shows lastAppliedAt exactly as given and omits it when absent', () => {
    const lastAppliedAt = '2026-07-08T01:02:03.000Z';
    mockFound(createProposal({ lastAppliedAt }));
    const { unmount } = render(<ChangeProposalDetail proposalId="p" />);
    expect(
      screen.getByText(format(new Date(lastAppliedAt), DATE_FORMAT)),
    ).toBeTruthy();
    expect(
      screen.getByText('change_proposal_viewer.detail.last_applied_at'),
    ).toBeTruthy();
    unmount();

    mockFound(createProposal({ lastAppliedAt: undefined }));
    render(<ChangeProposalDetail proposalId="p" />);
    expect(
      screen.queryByText('change_proposal_viewer.detail.last_applied_at'),
    ).toBeNull();
  });

  it('renders operations in the response order', () => {
    mockFound(
      createProposal({
        operations: [
          createOperation('op-z'),
          createOperation('op-a'),
          createOperation('op-m'),
        ],
      }),
    );
    render(<ChangeProposalDetail proposalId="p" />);
    expect(
      screen.getAllByText(/^\/path\//).map((el) => el.textContent),
    ).toEqual(['/path/op-z', '/path/op-a', '/path/op-m']);
  });

  it('links a revert proposal to the original proposal', () => {
    mockFound(
      createProposal({ entry: 'revert', revertOf: 'original-proposal-id' }),
    );
    render(<ChangeProposalDetail proposalId="p" />);
    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe(
      buildProposalHref('original-proposal-id'),
    );
  });

  it('shows no link for a proposal that is not a revert', () => {
    mockFound(createProposal());
    render(<ChangeProposalDetail proposalId="p" />);
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('shows one not-found display and no proposal content', () => {
    mockFetch({ data: { type: 'not-found' } });
    render(<ChangeProposalDetail proposalId="p" />);
    expect(
      screen.getByText('change_proposal_viewer.detail.not_found'),
    ).toBeTruthy();
    expect(
      screen.queryByText('change_proposal_viewer.detail.error'),
    ).toBeNull();
    expect(screen.queryByText(/^\/path\//)).toBeNull();
  });

  it('shows a different display for a communication failure', () => {
    mockFetch({ error: new Error('network') });
    render(<ChangeProposalDetail proposalId="p" />);
    expect(
      screen.getByText('change_proposal_viewer.detail.error'),
    ).toBeTruthy();
    expect(
      screen.queryByText('change_proposal_viewer.detail.not_found'),
    ).toBeNull();
  });

  it('keeps the proposal when a refetch fails', () => {
    mockFetch({
      data: { type: 'found', proposal: createProposal() },
      error: new Error('refetch failed'),
    });
    render(<ChangeProposalDetail proposalId="p" />);

    expect(screen.getByText('/path/op-a')).toBeTruthy();
    expect(
      screen.queryByText('change_proposal_viewer.detail.error'),
    ).toBeNull();
  });

  it('shows neither not-found nor error while loading', () => {
    mockFetch({ isLoading: true });
    render(<ChangeProposalDetail proposalId="p" />);
    expect(
      screen.queryByText('change_proposal_viewer.detail.not_found'),
    ).toBeNull();
    expect(
      screen.queryByText('change_proposal_viewer.detail.error'),
    ).toBeNull();
  });

  it('renders no digit that stands for a count of operations', () => {
    mockFound(
      createProposal({
        operations: [
          createOperation('op-a'),
          createOperation('op-b'),
          createOperation('op-c'),
        ],
      }),
    );
    const { container } = render(<ChangeProposalDetail proposalId="p" />);
    const header = within(container).getByText(
      'change_proposal_viewer.detail.operations',
    );
    expect(header.textContent).not.toMatch(/\d/);
    expect(header.parentElement?.textContent ?? '').not.toMatch(/\(\d+\)/);
  });
});

describe('ChangeProposalDetail with a revert', () => {
  const BUTTON = 'change_proposal_viewer.revert_all.button';
  const SUBMIT = 'change_proposal_viewer.revert_all.confirm_submit';
  const RESULT_TITLE = 'change_proposal_viewer.revert_all.result_title';
  const NOT_FOUND = 'change_proposal_viewer.detail.not_found';

  const revertibleCreate: OperationView = {
    key: 'op-create',
    type: 'create',
    status: 'applied',
    page: { id: 'page-created', path: '/created-page' },
    path: '/created-page',
    resultRevisionId: 'rev-created',
    revertability: { revertible: true },
  };
  const result: RevertResult = {
    revertProposalId: 'revert-1',
    operations: [{ key: 'op-create', outcome: 'reverted' }],
  };
  const beforeRevert = createProposal({ operations: [revertibleCreate] });

  beforeEach(() => {
    vi.mocked(useSWRxChangeProposal).mockReset();
    vi.mocked(revertOperations).mockReset();
    vi.mocked(refreshAfterPageChange).mockReset();
    vi.mocked(useRevertProgress).mockReset();
    vi.mocked(useRevertProgress).mockImplementation(({ sentKeys }) => ({
      entries: sentKeys.map((key) => ({ key, state: 'reverted' as const })),
      isSettled: true,
      isTimedOut: false,
    }));
  });

  const revertAll = async (): Promise<void> => {
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: BUTTON }));
    await user.click(await screen.findByRole('button', { name: SUBMIT }));
  };

  it('shows the result list with the result of the revert', async () => {
    vi.mocked(revertOperations).mockResolvedValue({ type: 'done', result });
    mockFound(beforeRevert);
    render(<ChangeProposalDetail proposalId="proposal-1" />, {
      wrapper: Provider,
    });

    await revertAll();

    expect(await screen.findByText(RESULT_TITLE)).toBeTruthy();
    expect(revertOperations).toHaveBeenCalledWith('proposal-1', ['op-create']);
    const [args] = vi.mocked(useRevertProgress).mock.calls.at(-1) ?? [];
    expect(args?.result).toBe(result);
    expect(args?.originalProposalId).toBe('proposal-1');
  });

  it('keeps the reverted create with its path and the result list after the refetch', async () => {
    vi.mocked(revertOperations).mockResolvedValue({ type: 'done', result });
    mockFound(beforeRevert);
    const { rerender } = render(
      <ChangeProposalDetail proposalId="proposal-1" />,
      {
        wrapper: Provider,
      },
    );
    await revertAll();
    await screen.findByText(RESULT_TITLE);

    // The page made by the create was deleted completely by the revert.
    mockFound(
      createProposal({
        status: 'reverted',
        operations: [
          {
            key: 'op-create',
            type: 'create',
            status: 'reverted',
            path: '/created-page',
            revertedByProposalId: 'revert-1',
          },
        ],
      }),
    );
    rerender(<ChangeProposalDetail proposalId="proposal-1" />);

    expect(screen.queryByRole('button', { name: BUTTON })).toBeNull();
    expect(screen.getByText(RESULT_TITLE)).toBeTruthy();
    const operationSection = screen
      .getByText('change_proposal_viewer.detail.operations')
      .closest('section');
    if (operationSection == null) {
      throw new Error('no operations section');
    }
    expect(within(operationSection).getByText('/created-page')).toBeTruthy();
    expect(
      within(operationSection).getByText(OPERATION_STATUS_LABEL_KEYS.reverted),
    ).toBeTruthy();
  });

  it('keeps the last display and the result list when the refetch says not-found while a result is shown', async () => {
    vi.mocked(revertOperations).mockResolvedValue({ type: 'done', result });
    mockFound(beforeRevert);
    const { rerender } = render(
      <ChangeProposalDetail proposalId="proposal-1" />,
      {
        wrapper: Provider,
      },
    );
    await revertAll();
    await screen.findByText(RESULT_TITLE);

    mockFetch({ data: { type: 'not-found' } });
    rerender(<ChangeProposalDetail proposalId="proposal-1" />);

    expect(screen.queryByText(NOT_FOUND)).toBeNull();
    expect(screen.getByText(RESULT_TITLE)).toBeTruthy();
    expect(screen.getByText(/Alice Smith/)).toBeTruthy();
    expect(screen.getAllByText('/created-page').length).toBeGreaterThan(0);
  });

  it('shows not-found when the refetch says not-found and no result is shown', () => {
    mockFound(beforeRevert);
    const { rerender } = render(
      <ChangeProposalDetail proposalId="proposal-1" />,
      {
        wrapper: Provider,
      },
    );

    mockFetch({ data: { type: 'not-found' } });
    rerender(<ChangeProposalDetail proposalId="proposal-1" />);

    expect(screen.getByText(NOT_FOUND)).toBeTruthy();
    expect(screen.queryByText('/created-page')).toBeNull();
  });

  it('drops the result and the kept display when another proposal is opened', async () => {
    vi.mocked(revertOperations).mockResolvedValue({ type: 'done', result });
    mockFound(beforeRevert);
    const { rerender } = render(
      <ChangeProposalDetail proposalId="proposal-1" />,
      {
        wrapper: Provider,
      },
    );
    await revertAll();
    await screen.findByText(RESULT_TITLE);

    mockFetch({ data: { type: 'not-found' } });
    rerender(<ChangeProposalDetail proposalId="proposal-2" />);

    expect(screen.getByText(NOT_FOUND)).toBeTruthy();
    expect(screen.queryByText(RESULT_TITLE)).toBeNull();
  });

  it('starts a new revert while an earlier result is shown', async () => {
    const resultA: RevertResult = {
      revertProposalId: 'revert-a',
      operations: [{ key: 'op-create', outcome: 'reverted' }],
    };
    const resultB: RevertResult = {
      revertProposalId: 'revert-b',
      operations: [{ key: 'op-b', outcome: 'reverted' }],
    };
    vi.mocked(revertOperations)
      .mockResolvedValueOnce({ type: 'done', result: resultA })
      .mockResolvedValueOnce({ type: 'done', result: resultB });
    mockFound(beforeRevert);
    const { rerender } = render(
      <ChangeProposalDetail proposalId="proposal-1" />,
      {
        wrapper: Provider,
      },
    );
    await revertAll();
    await screen.findByText(RESULT_TITLE);

    mockFound(
      createProposal({
        operations: [
          { ...revertibleCreate, revertability: undefined },
          {
            key: 'op-b',
            type: 'edit',
            status: 'applied',
            page: { id: 'page-b', path: '/second-page' },
            revertability: { revertible: true },
          },
        ],
      }),
    );
    rerender(<ChangeProposalDetail proposalId="proposal-1" />);
    await revertAll();

    await waitFor(() => {
      const [args] = vi.mocked(useRevertProgress).mock.calls.at(-1) ?? [];
      expect(args?.result).toBe(resultB);
      expect(args?.sentKeys).toEqual(['op-b']);
    });
    expect(revertOperations).toHaveBeenLastCalledWith('proposal-1', ['op-b']);
    const resultList = screen.getByText(RESULT_TITLE).closest('section');
    if (resultList == null) {
      throw new Error('no result list');
    }
    expect(within(resultList).getByText('/second-page')).toBeTruthy();
    expect(within(resultList).queryByText('/created-page')).toBeNull();
  });

  it.each<{ name: string; data: ChangeProposalFetchResult }>([
    {
      name: 'everything is already reverted',
      data: {
        type: 'found',
        proposal: createProposal({
          operations: [
            {
              ...revertibleCreate,
              status: 'reverted',
              revertability: undefined,
            },
          ],
        }),
      },
    },
    {
      name: 'the created page is gone but not marked yet',
      data: { type: 'not-found' },
    },
  ])('says the result is unknown beside the operations when no answer arrives and $name', async ({
    data,
  }) => {
    vi.mocked(revertOperations).mockResolvedValue({ type: 'no-response' });
    vi.mocked(refreshAfterPageChange).mockImplementation(async () => {
      mockFetch({ data });
    });
    mockFound(beforeRevert);
    render(<ChangeProposalDetail proposalId="proposal-1" />, {
      wrapper: Provider,
    });

    await revertAll();
    await waitFor(() =>
      expect(refreshAfterPageChange).toHaveBeenCalledWith('proposal-1'),
    );
    await act(async () => {});

    expect(
      screen.getByText('change_proposal_viewer.revert_all.no_response'),
    ).toBeTruthy();
    expect(
      screen.queryByText('change_proposal_viewer.revert_all.error'),
    ).toBeNull();
    expect(screen.getByText('/created-page')).toBeTruthy();
    expect(screen.queryByText(NOT_FOUND)).toBeNull();
  });

  it('shows an error and leaves the detail unchanged when the revert fails', async () => {
    vi.mocked(revertOperations).mockResolvedValue({ type: 'refused' });
    mockFound(beforeRevert);
    render(<ChangeProposalDetail proposalId="proposal-1" />, {
      wrapper: Provider,
    });

    await revertAll();

    expect(
      await screen.findByText('change_proposal_viewer.revert_all.error'),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        screen.queryByText('change_proposal_viewer.revert_all.confirm_title'),
      ).toBeNull();
    });
    expect(refreshAfterPageChange).not.toHaveBeenCalled();
    expect(screen.queryByText(RESULT_TITLE)).toBeNull();
    expect(screen.getByRole('button', { name: BUTTON })).toBeTruthy();
    expect(screen.getByText('/created-page')).toBeTruthy();
  });

  it('closes an open confirmation when another proposal is opened', async () => {
    mockFound(beforeRevert);
    const { rerender } = render(
      <ChangeProposalDetail proposalId="proposal-1" />,
      { wrapper: Provider },
    );
    await userEvent.click(screen.getByRole('button', { name: BUTTON }));
    await screen.findByRole('button', { name: SUBMIT });

    mockFound(
      createProposal({
        id: 'proposal-2',
        operations: [{ ...revertibleCreate, key: 'op-other' }],
      }),
    );
    rerender(<ChangeProposalDetail proposalId="proposal-2" />);

    expect(screen.queryByRole('button', { name: SUBMIT })).toBeNull();
    expect(screen.getAllByRole('button', { name: BUTTON })).toHaveLength(1);
  });

  it('is still sending, then shows the result once, when the page is left and opened again meanwhile', async () => {
    const request = Promise.withResolvers<{
      type: 'done';
      result: RevertResult;
    }>();
    vi.mocked(revertOperations).mockReturnValue(request.promise);
    mockFound(beforeRevert);
    const Page = ({ isDetail }: { readonly isDetail: boolean }) => (
      <Provider>
        {isDetail && <ChangeProposalDetail proposalId="proposal-1" />}
      </Provider>
    );
    const { rerender } = render(<Page isDetail />);
    await revertAll();

    rerender(<Page isDetail={false} />);
    rerender(<Page isDetail />);
    expect(
      screen
        .getByRole('button', { name: BUTTON })
        .getAttribute('aria-disabled'),
    ).toBe('true');

    await act(async () => request.resolve({ type: 'done', result }));
    expect(screen.getByText(RESULT_TITLE)).toBeTruthy();

    rerender(<Page isDetail={false} />);
    rerender(<Page isDetail />);
    expect(screen.queryByText(RESULT_TITLE)).toBeNull();
  });

  it('shows not-found on a later refetch when the revert was refused', async () => {
    vi.mocked(revertOperations).mockResolvedValue({ type: 'refused' });
    mockFound(beforeRevert);
    const { rerender } = render(
      <ChangeProposalDetail proposalId="proposal-1" />,
      { wrapper: Provider },
    );
    await revertAll();
    await screen.findByText('change_proposal_viewer.revert_all.error');

    mockFetch({ data: { type: 'not-found' } });
    rerender(<ChangeProposalDetail proposalId="proposal-1" />);

    expect(screen.getByText(NOT_FOUND)).toBeTruthy();
    expect(screen.queryByText('/created-page')).toBeNull();
  });

  it('keeps telling that the revert was refused when a refetch leaves nothing to revert', async () => {
    vi.mocked(revertOperations).mockResolvedValue({ type: 'refused' });
    mockFound(beforeRevert);
    const { rerender } = render(
      <ChangeProposalDetail proposalId="proposal-1" />,
      { wrapper: Provider },
    );
    await revertAll();
    await screen.findByText('change_proposal_viewer.revert_all.error');

    mockFound(
      createProposal({
        operations: [
          {
            ...revertibleCreate,
            status: 'reverted',
            revertability: undefined,
          },
        ],
      }),
    );
    rerender(<ChangeProposalDetail proposalId="proposal-1" />);

    expect(screen.queryByRole('button', { name: BUTTON })).toBeNull();
    expect(
      screen.getByText('change_proposal_viewer.revert_all.error'),
    ).toBeTruthy();
  });
});

describe('ChangeProposalDetail revert request', () => {
  const REQUEST_BUTTON = 'change_proposal_viewer.revert_request.button';

  beforeEach(() => {
    vi.mocked(useSWRxChangeProposal).mockReset();
  });

  it('offers the revert request to a non-requester', () => {
    mockFound(createProposal({ isRequester: false }));
    render(<ChangeProposalDetail proposalId="proposal-1" />);
    expect(screen.getByRole('button', { name: REQUEST_BUTTON })).toBeTruthy();
  });

  it('does not offer the revert request to the requester', () => {
    mockFound(createProposal({ isRequester: true }));
    render(<ChangeProposalDetail proposalId="proposal-1" />);
    expect(screen.queryByRole('button', { name: REQUEST_BUTTON })).toBeNull();
  });
});

describe('ChangeProposalDetail requester-only area', () => {
  const PlaceholderSection = ({
    proposalId,
  }: RequesterOnlySectionProps): JSX.Element => (
    <div data-testid="requester-only-placeholder">{proposalId}</div>
  );

  beforeEach(() => {
    vi.mocked(useSWRxChangeProposal).mockReset();
    requesterOnlyMocks.loader.mockReset();
    requesterOnlyMocks.loader.mockImplementation(
      async (): Promise<ComponentType<RequesterOnlySectionProps>> =>
        PlaceholderSection,
    );
    for (const key of Object.keys(requesterOnlyMocks.sections)) {
      delete requesterOnlyMocks.sections[key];
    }
    requesterOnlyMocks.sections['ai-chat'] = requesterOnlyMocks.loader;
  });

  it('shows the registered placeholder to the requester with the proposal id', async () => {
    mockFound(createProposal({ isRequester: true }));
    render(<ChangeProposalDetail proposalId="proposal-1" />);

    const placeholder = await screen.findByTestId('requester-only-placeholder');
    expect(placeholder.textContent).toBe('proposal-1');
  });

  it('shows no requester-only area and never loads it for a non-requester', async () => {
    mockFound(createProposal({ isRequester: false }));
    render(<ChangeProposalDetail proposalId="proposal-1" />);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId('requester-only-placeholder')).toBeNull();
    expect(requesterOnlyMocks.loader).not.toHaveBeenCalled();
  });
});

describe('ChangeProposalDetail AI record section registration', () => {
  beforeEach(async () => {
    vi.mocked(useSWRxChangeProposal).mockReset();
    for (const key of Object.keys(requesterOnlyMocks.sections)) {
      delete requesterOnlyMocks.sections[key];
    }
    const actual = await vi.importActual<
      typeof import('../requester-only-sections')
    >('../requester-only-sections');
    requesterOnlyMocks.sections['ai-chat'] =
      actual.REQUESTER_ONLY_SECTIONS['ai-chat'];
  });

  it('shows the AI record to the requester', async () => {
    mockFound(createProposal({ isRequester: true }));
    render(<ChangeProposalDetail proposalId="proposal-1" />);

    expect(await screen.findByText('AI summary text')).toBeTruthy();
  });
});

describe('ChangeProposalDetail AI follow-up and rework actions', () => {
  const FOLLOW_UP = 'change_proposal_chat.follow_up.button';
  const REWORK = 'change_proposal_chat.rework.button';

  const proposalWithRemaining = (isRequester: boolean): ChangeProposalView =>
    createProposal({
      isRequester,
      status: 'partially-applied',
      operations: [
        createOperation('op-a'),
        { ...createOperation('op-b'), status: 'stale' },
      ],
    });

  beforeEach(() => {
    vi.mocked(useSWRxChangeProposal).mockReset();
    getDefaultStore().set(aiEnabledAtom, true);
  });

  afterEach(() => {
    getDefaultStore().set(aiEnabledAtom, false);
  });

  it('offers the requester a follow-up and a rework of the applied operation', async () => {
    mockFound(proposalWithRemaining(true));
    render(<ChangeProposalDetail proposalId="proposal-1" />);

    expect(await screen.findByRole('button', { name: FOLLOW_UP })).toBeTruthy();
    expect(await screen.findAllByRole('button', { name: REWORK })).toHaveLength(
      1,
    );
  });

  it('offers neither to a non-requester', async () => {
    mockFound(proposalWithRemaining(false));
    render(<ChangeProposalDetail proposalId="proposal-1" />);

    await REQUESTER_ACTION_SLOTS['ai-chat']?.proposal?.();
    await REQUESTER_ACTION_SLOTS['ai-chat']?.operation?.();
    await act(async () => {});
    expect(screen.queryByRole('button', { name: FOLLOW_UP })).toBeNull();
    expect(screen.queryByRole('button', { name: REWORK })).toBeNull();
  });
});
