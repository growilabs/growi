// @vitest-environment happy-dom

import type { ReactNode } from 'react';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
// biome-ignore lint/style/noRestrictedImports: import only types
import type { AxiosResponse } from 'axios';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import * as apiv3Client from '~/client/util/apiv3-client';
import { OPERATION_STATUS_LABEL_KEYS } from '~/features/change-proposal/client/shared';
import type { ChangeProposalView } from '~/features/change-proposal/interfaces';

import type {
  AiRecordView,
  HeldDraftView,
  ProposeChangesToolOutput,
} from '../../interfaces';
import { ProposeChangesToolPart } from '.';
import type { SendChatMessage } from './use-send-based-on-request';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('./OperationDiff', () => ({
  OperationDiff: () => <div data-testid="operation-diff" />,
}));

vi.mock('~/client/util/apiv3-client');
const mockedGet = vi.spyOn(apiv3Client, 'apiv3Get');

// Assigned after creation: overrides passed to mock() would be proxied deeply.
const responseOf = <T,>(data: T): AxiosResponse<T> =>
  Object.assign(mock<AxiosResponse<T>>(), { data });

const PROPOSAL_ID = '0123456789abcdef01234567';
const DRAFT_ID = 'draft-1';

const proposalNow = (
  status: ChangeProposalView['operations'][number]['status'],
): ChangeProposalView => ({
  id: PROPOSAL_ID,
  requester: { id: 'u1', username: 'alice', name: 'Alice' },
  entry: 'ai-chat',
  createdAt: '2026-12-01T00:00:00.000Z',
  status: 'pending',
  isRequester: true,
  viewerRole: 'requester',
  requesterState: {
    lifecycle: 'open',
    perPageNotifications: { value: true, isEnabledBySettings: false },
  },
  operations: [
    { key: 'k1', type: 'edit', status, page: { id: 'p1', path: '/a' } },
  ],
});

const record: AiRecordView = {
  proposalId: PROPOSAL_ID,
  summary: 'Fix the typos',
  modelLabel: 'model-x',
  thread: { id: 't1', isDeleted: false },
  readPages: [],
  createdAt: '2026-12-01T00:00:00.000Z',
};

const draftNow = (overrides: Partial<HeldDraftView> = {}): HeldDraftView => ({
  id: DRAFT_ID,
  state: 'held',
  summary: 'Fix the typos',
  reasons: ['ai-suggested-target'],
  operations: [
    {
      key: 'd1',
      type: 'edit',
      isAiSuggestion: false,
      isPlacementSpecified: false,
      page: { id: 'p1', path: '/a' },
      baseRevisionId: 'rev-1',
      proposedBody: 'new body',
    },
  ],
  narrowerReadPages: [],
  ...overrides,
});

// What the tool returned when the conversation ran; the cards must not show it.
const proposedOutput: ProposeChangesToolOutput = {
  result: 'proposed',
  proposalId: PROPOSAL_ID,
  operations: [{ key: 'k1', type: 'edit', path: '/a', status: 'pending' }],
};

const heldOutput: ProposeChangesToolOutput = {
  result: 'held',
  draftId: DRAFT_ID,
  reasons: ['ai-suggested-target'],
  operations: [{ type: 'edit', path: '/a', isAiSuggestion: false }],
};

let currentProposal: ChangeProposalView;
let currentDraft: HeldDraftView;

const renderPart = (
  part: { state: string; output?: unknown },
  sendMessage = vi.fn<SendChatMessage>().mockResolvedValue(undefined),
) => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SWRConfig value={{ dedupingInterval: 0, provider: () => new Map() }}>
      {children}
    </SWRConfig>
  );
  const { container } = render(
    <ProposeChangesToolPart part={part} sendMessage={sendMessage} />,
    { wrapper },
  );
  return { container, sendMessage };
};

describe('ProposeChangesToolPart', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentProposal = proposalNow('applied');
    currentDraft = draftNow();
    mockedGet.mockImplementation((url: string) => {
      if (url.startsWith('/change-proposal-ai/records/')) {
        return Promise.resolve(responseOf({ record }));
      }
      if (url.startsWith('/change-proposal-ai/drafts/')) {
        return Promise.resolve(responseOf({ draft: currentDraft }));
      }
      return Promise.resolve(responseOf({ proposal: currentProposal }));
    });
  });

  it('shows the Change Proposal in its current state, not the state the tool returned', async () => {
    renderPart({ state: 'output-available', output: proposedOutput });

    const row = (await screen.findAllByRole('listitem'))[0];
    expect(
      within(row).getByText(OPERATION_STATUS_LABEL_KEYS.applied),
    ).toBeTruthy();
    expect(
      within(row).queryByText(OPERATION_STATUS_LABEL_KEYS.pending),
    ).toBeNull();
  });

  it('passes the chat send function to the card for follow-up requests', async () => {
    currentProposal = proposalNow('stale');
    const { sendMessage } = renderPart({
      state: 'output-available',
      output: proposedOutput,
    });

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'change_proposal_chat.recreate_with_ai',
      }),
    );

    await waitFor(() => {
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });
    expect(sendMessage.mock.calls[0][1].body.proposalBase).toEqual({
      proposalId: PROPOSAL_ID,
      relation: 'follow-up',
      operationKeys: ['k1'],
    });
  });

  it('shows a held draft that is still held as the held-draft card', async () => {
    renderPart({ state: 'output-available', output: heldOutput });

    expect(
      await screen.findByText('change_proposal_chat.held.title'),
    ).toBeTruthy();
  });

  it('shows a held draft that has since become a Change Proposal as that Change Proposal', async () => {
    currentDraft = draftNow({ state: 'proposed', proposalId: PROPOSAL_ID });
    renderPart({ state: 'output-available', output: heldOutput });

    const row = (await screen.findAllByRole('listitem'))[0];
    expect(
      within(row).getByText(OPERATION_STATUS_LABEL_KEYS.applied),
    ).toBeTruthy();
    expect(screen.queryByText('change_proposal_chat.held.title')).toBeNull();
  });

  it.each<[string, { state: string; output?: unknown }]>([
    [
      'a refusal',
      {
        state: 'output-available',
        output: { result: 'rejected', code: 'target-unavailable' },
      },
    ],
    [
      'a context error',
      {
        state: 'output-available',
        output: { result: 'context_error', reason: 'no run context' },
      },
    ],
    ['no output', { state: 'output-available', output: null }],
    ['a string output', { state: 'output-available', output: 'proposed' }],
    [
      'an unknown result',
      { state: 'output-available', output: { result: 'drafted' } },
    ],
    [
      'a proposal without an ID',
      { state: 'output-available', output: { result: 'proposed' } },
    ],
    [
      'a proposal with an empty ID',
      {
        state: 'output-available',
        output: { result: 'proposed', proposalId: '' },
      },
    ],
    [
      'a held draft whose ID is not a string',
      { state: 'output-available', output: { result: 'held', draftId: 3 } },
    ],
    ['a call still running', { state: 'input-available' }],
    [
      'a failed call',
      {
        state: 'output-error',
        output: { result: 'proposed', proposalId: PROPOSAL_ID },
      },
    ],
  ])('renders nothing and fetches nothing for %s', (_label, part) => {
    const { container } = renderPart(part);

    expect(container.textContent).toBe('');
    expect(mockedGet).not.toHaveBeenCalled();
  });
});
