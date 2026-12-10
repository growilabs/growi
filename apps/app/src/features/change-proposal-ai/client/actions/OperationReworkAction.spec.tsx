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
import { OperationReworkAction } from './OperationReworkAction';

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

const BUTTON = 'change_proposal_chat.rework.button';

const operation = (
  key: string,
  status: OperationView['status'],
): OperationView => ({
  key,
  type: 'edit',
  status,
  page: { id: `page-${key}`, path: `/docs/${key}` },
});

const applied = operation('applied-op', 'applied');

const proposal: ChangeProposalView = {
  id: 'proposal-1',
  requester: { id: 'user-1', username: 'alice', name: 'Alice' },
  entry: 'ai-chat',
  createdAt: '2026-12-01T00:00:00.000Z',
  status: 'applied',
  isRequester: true,
  viewerRole: 'requester',
  operations: [applied],
};

const mockRecord = (data: AiRecordFetchResult | undefined): void => {
  vi.mocked(useAiRecord).mockReturnValue(
    mock<SWRResponse<AiRecordFetchResult, Error>>({ data, error: undefined }),
  );
};

const renderAction = (target: OperationView, aiEnabled = true) => {
  const store = createStore();
  store.set(aiEnabledAtom, aiEnabled);
  return render(
    <Provider store={store}>
      <OperationReworkAction proposal={proposal} operation={target} />
    </Provider>,
  );
};

describe('OperationReworkAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRecord({
      type: 'found',
      record: {
        proposalId: 'proposal-1',
        summary: 'summary',
        modelLabel: 'Model X',
        thread: { id: 'thread-1', isDeleted: false },
        readPages: [],
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    });
  });

  it.each([
    'applied',
    'revert-refused',
  ] as const)('offers a rework for an operation that is %s', (status) => {
    renderAction(operation('op', status));

    expect(screen.getByRole('button', { name: BUTTON })).toBeTruthy();
  });

  it.each([
    'pending',
    'stale',
    'failed',
    'skipped',
    'reverted',
  ] as const)('offers nothing for an operation that is %s', (status) => {
    renderAction(operation('op', status));

    expect(screen.queryByRole('button', { name: BUTTON })).toBeNull();
  });

  it('offers nothing when AI is disabled', () => {
    renderAction(applied, false);

    expect(screen.queryByRole('button', { name: BUTTON })).toBeNull();
  });

  it('sends a rework of this one operation to the conversation that made the proposal', async () => {
    renderAction(applied);

    await userEvent.click(screen.getByRole('button', { name: BUTTON }));

    expect(openChatAndSend).toHaveBeenCalledExactlyOnceWith('thread-1', {
      text: 'change_proposal_chat.request.rework /docs/applied-op',
      body: {
        proposalBase: {
          proposalId: 'proposal-1',
          relation: 'rework',
          operationKeys: ['applied-op'],
        },
      },
    });
  });

  it('sends in a new conversation when the proposal has no AI record', async () => {
    mockRecord({ type: 'not-found' });
    renderAction(applied);

    await userEvent.click(screen.getByRole('button', { name: BUTTON }));

    expect(openChatAndSend).toHaveBeenCalledExactlyOnceWith(
      undefined,
      expect.objectContaining({
        body: {
          proposalBase: expect.objectContaining({ relation: 'rework' }),
        },
      }),
    );
  });
});
