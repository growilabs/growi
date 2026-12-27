// @vitest-environment happy-dom

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createStore, Provider } from 'jotai';
import type { SWRResponse } from 'swr';
import { mock } from 'vitest-mock-extended';

import type {
  ChangeProposalView,
  OperationView,
} from '~/features/change-proposal/interfaces';
import type { ChatSidebarActions } from '~/features/mastra/client/status/chat-sidebar';
import { aiEnabledAtom } from '~/states/server-configurations';

import type { AiRecordFetchResult } from '../record/use-ai-record';
import { useAiRecord } from '../record/use-ai-record';
import { ProposalFollowUpAction } from './ProposalFollowUpAction';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { paths?: string }) =>
      options?.paths == null ? key : `${key}${options.paths}`,
  }),
}));

vi.mock('../record/use-ai-record', () => ({ useAiRecord: vi.fn() }));

const openChatAndSend = vi.hoisted(() => vi.fn());
vi.mock('~/features/mastra/client/status/chat-sidebar', () => ({
  useChatSidebarActions: (): ChatSidebarActions =>
    mock<ChatSidebarActions>({ openChatAndSend }),
}));

const BUTTON = 'change_proposal_chat.follow_up.button';

const operation = (
  key: string,
  status: OperationView['status'],
  overrides: Partial<OperationView> = {},
): OperationView => ({
  key,
  type: 'edit',
  status,
  page: { id: `page-${key}`, path: `/docs/${key}` },
  ...overrides,
});

const proposalOf = (
  operations: readonly OperationView[],
): ChangeProposalView => ({
  id: 'proposal-1',
  requester: { id: 'user-1', username: 'alice', name: 'Alice' },
  entry: 'ai-chat',
  createdAt: '2026-12-01T00:00:00.000Z',
  status: 'partially-applied',
  isRequester: true,
  viewerRole: 'requester',
  operations,
});

const mockRecord = (
  result: Partial<SWRResponse<AiRecordFetchResult, Error>>,
): void => {
  vi.mocked(useAiRecord).mockReturnValue(
    mock<SWRResponse<AiRecordFetchResult, Error>>({
      data: undefined,
      error: undefined,
      ...result,
    }),
  );
};

const foundRecord = (isDeleted: boolean): AiRecordFetchResult => ({
  type: 'found',
  record: {
    proposalId: 'proposal-1',
    summary: 'summary',
    modelLabel: 'Model X',
    thread: { id: 'thread-1', isDeleted },
    readPages: [],
    createdAt: '2026-12-01T00:00:00.000Z',
  },
});

const renderAction = (proposal: ChangeProposalView, aiEnabled = true) => {
  const store = createStore();
  store.set(aiEnabledAtom, aiEnabled);
  return render(
    <Provider store={store}>
      <ProposalFollowUpAction proposal={proposal} />
    </Provider>,
  );
};

const mixed = proposalOf([
  operation('applied-op', 'applied'),
  operation('stale-op', 'stale'),
  operation('failed-op', 'failed'),
]);

describe('ProposalFollowUpAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRecord({ data: foundRecord(false) });
  });

  it('offers a follow-up when some operations remain unapplied', () => {
    renderAction(mixed);

    expect(screen.getByRole('button', { name: BUTTON })).toBeTruthy();
  });

  it('offers nothing when every operation was applied or skipped by the requester', () => {
    renderAction(
      proposalOf([
        operation('applied-op', 'applied'),
        operation('skipped-op', 'skipped', { reason: 'skipped-by-requester' }),
      ]),
    );

    expect(screen.queryByRole('button', { name: BUTTON })).toBeNull();
  });

  it('offers nothing when AI is disabled', () => {
    renderAction(mixed, false);

    expect(screen.queryByRole('button', { name: BUTTON })).toBeNull();
  });

  it('sends the remaining operations to the conversation that made the proposal', async () => {
    renderAction(mixed);

    await userEvent.click(screen.getByRole('button', { name: BUTTON }));

    expect(openChatAndSend).toHaveBeenCalledExactlyOnceWith('thread-1', {
      text: 'change_proposal_chat.request.follow_up /docs/stale-op /docs/failed-op',
      body: {
        proposalBase: {
          proposalId: 'proposal-1',
          relation: 'follow-up',
          operationKeys: ['stale-op', 'failed-op'],
        },
      },
    });
  });

  it('sends in a new conversation when the conversation was deleted', async () => {
    mockRecord({ data: foundRecord(true) });
    renderAction(mixed);

    await userEvent.click(screen.getByRole('button', { name: BUTTON }));

    expect(openChatAndSend).toHaveBeenCalledExactlyOnceWith(
      undefined,
      expect.objectContaining({
        body: {
          proposalBase: expect.objectContaining({ relation: 'follow-up' }),
        },
      }),
    );
  });

  it('sends in a new conversation when the proposal has no AI record', async () => {
    mockRecord({ data: { type: 'not-found' } });
    renderAction(mixed);

    await userEvent.click(screen.getByRole('button', { name: BUTTON }));

    expect(openChatAndSend).toHaveBeenCalledExactlyOnceWith(
      undefined,
      expect.anything(),
    );
  });

  it('cannot be pressed while the AI record fails to load for another reason', async () => {
    mockRecord({ data: undefined, error: new Error('server error') });
    renderAction(mixed);

    const button = screen.getByRole('button', { name: BUTTON });
    await userEvent.click(button);

    expect(button.hasAttribute('disabled')).toBe(true);
    expect(openChatAndSend).not.toHaveBeenCalled();
  });

  it('cannot be pressed until the AI record has loaded', async () => {
    mockRecord({ data: undefined });
    renderAction(mixed);

    const button = screen.getByRole('button', { name: BUTTON });
    await userEvent.click(button);

    expect(button.hasAttribute('disabled')).toBe(true);
    expect(openChatAndSend).not.toHaveBeenCalled();
  });
});
