// @vitest-environment happy-dom

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createStore, Provider } from 'jotai';
import type { SWRResponse } from 'swr';
import { mock } from 'vitest-mock-extended';

import { aiEnabledAtom } from '~/states/server-configurations';

import type { AiRecordView } from '../../interfaces';
import { AiRecordSection } from './AiRecordSection';
import type { AiRecordFetchResult } from './use-ai-record';
import { useAiRecord } from './use-ai-record';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('./use-ai-record', () => ({ useAiRecord: vi.fn() }));

const openChat = vi.hoisted(() => vi.fn());
vi.mock('~/features/mastra/client/status/chat-sidebar', () => ({
  useChatSidebarActions: () => ({ openChat, close: vi.fn() }),
}));

const OPEN = 'change_proposal_chat.record.open_conversation';
const DELETED = 'change_proposal_chat.record.conversation_deleted';

const record: AiRecordView = {
  proposalId: 'p1',
  summary: 'Fix typos',
  modelLabel: 'Model X',
  thread: { id: 'thread-1', isDeleted: false },
  readPages: [{ id: 'pg1', path: '/docs/a' }],
  createdAt: '2026-12-01T00:00:00.000Z',
};

const mockResult = (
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

const renderSection = (aiEnabled: boolean) => {
  const store = createStore();
  store.set(aiEnabledAtom, aiEnabled);
  return render(
    <Provider store={store}>
      <AiRecordSection proposalId="p1" />
    </Provider>,
  );
};

describe('AiRecordSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the summary, the model name and links to the pages that are still viewable', () => {
    mockResult({ data: { type: 'found', record } });
    renderSection(true);

    expect(screen.getByText('Fix typos')).toBeTruthy();
    expect(screen.getByText(/Model X/)).toBeTruthy();
    const link = screen.getByRole('link', { name: '/docs/a' });
    expect(link.getAttribute('href')).toBe('/pg1');
  });

  it('opens the chat sidebar on the recorded thread', async () => {
    mockResult({ data: { type: 'found', record } });
    renderSection(true);

    await userEvent.click(screen.getByRole('button', { name: OPEN }));

    expect(openChat).toHaveBeenCalledWith('thread-1');
  });

  it('marks a deleted conversation and offers no way to open it', () => {
    mockResult({
      data: {
        type: 'found',
        record: { ...record, thread: { id: 'thread-1', isDeleted: true } },
      },
    });
    renderSection(true);

    expect(screen.getByText(DELETED)).toBeTruthy();
    expect(screen.queryByRole('button', { name: OPEN })).toBeNull();
    expect(screen.getByText('Fix typos')).toBeTruthy();
  });

  it('hides the open button but keeps the record when the AI feature is disabled', () => {
    mockResult({ data: { type: 'found', record } });
    renderSection(false);

    expect(screen.queryByRole('button', { name: OPEN })).toBeNull();
    expect(screen.queryByText(DELETED)).toBeNull();
    expect(screen.getByText('Fix typos')).toBeTruthy();
    expect(screen.getByRole('link', { name: '/docs/a' })).toBeTruthy();
  });

  it('renders nothing when the record does not exist', () => {
    mockResult({ data: { type: 'not-found' } });
    const { container } = renderSection(true);

    expect(container.innerHTML).toBe('');
  });

  it('renders nothing while loading', () => {
    mockResult({ data: undefined });
    const { container } = renderSection(true);

    expect(container.innerHTML).toBe('');
  });

  it('shows a short error when the record cannot be loaded', () => {
    mockResult({ error: new Error('boom') });
    renderSection(true);

    expect(
      screen.getByText('change_proposal_chat.record.load_failed'),
    ).toBeTruthy();
  });
});
