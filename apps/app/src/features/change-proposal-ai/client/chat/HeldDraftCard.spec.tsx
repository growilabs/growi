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
import type { PathSuggestion } from '~/features/ai-tools/suggest-path/interfaces/suggest-path-types';

import type { HeldDraftView } from '../../interfaces';
import { HeldDraftCard } from './HeldDraftCard';
import { HOLD_REASON_LABEL_KEYS } from './hold-reason-labels';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('./OperationDiff', () => ({
  OperationDiff: () => <div data-testid="operation-diff" />,
}));

vi.mock('./ProposalCard', () => ({
  ProposalCard: ({ proposalId }: { proposalId: string }) => (
    <div data-testid="proposal-card">{proposalId}</div>
  ),
}));

vi.mock('~/client/util/apiv3-client');
const mockedGet = vi.spyOn(apiv3Client, 'apiv3Get');
const mockedPost = vi.spyOn(apiv3Client, 'apiv3Post');

// Assigned after creation: overrides passed to mock() would be proxied deeply.
const responseOf = <T,>(data: T): AxiosResponse<T> =>
  Object.assign(mock<AxiosResponse<T>>(), { data });

const DRAFT_ID = 'draft-1';
const PROPOSAL_ID = '0123456789abcdef01234567';
const NARROWER_A = { pageId: 'aaaaaaaaaaaaaaaaaaaaaaaa', path: '/secret/a' };
const NARROWER_B = { pageId: 'bbbbbbbbbbbbbbbbbbbbbbbb', path: '/secret/b' };

type HeldOperation = HeldDraftView['operations'][number];

const editOp = (
  key: string,
  path: string,
  isAiSuggestion = false,
): HeldOperation => ({
  key,
  type: 'edit',
  isAiSuggestion,
  isPlacementSpecified: false,
  page: { id: `page-${key}`, path },
  baseRevisionId: `rev-${key}`,
  proposedBody: 'new body',
});

const createOp = (
  key: string,
  path: string,
  isPlacementSpecified: boolean,
): HeldOperation => ({
  key,
  type: 'create',
  isAiSuggestion: false,
  isPlacementSpecified,
  path,
  proposedBody: `body of ${key}`,
});

const draftOf = (overrides: Partial<HeldDraftView> = {}): HeldDraftView => ({
  id: DRAFT_ID,
  state: 'held',
  summary: 'Fix the typos in the guides',
  reasons: ['narrower-read'],
  operations: [editOp('k1', '/a')],
  narrowerReadPages: [NARROWER_A],
  ...overrides,
});

const suggestions: PathSuggestion[] = [
  {
    type: 'search',
    path: '/guides/',
    label: 'Guides',
    description: '',
    grant: 1,
  },
  {
    type: 'memo',
    path: '/user/alice/memo/',
    label: 'Memo',
    description: '',
    grant: 4,
  },
];

let currentDraft: HeldDraftView;
let confirmAnswers: Array<() => Promise<AxiosResponse>>;

const confirmRequests = (): unknown[] =>
  mockedPost.mock.calls
    .filter(([url]) => url.endsWith('/confirm'))
    .map(([, body]) => body);

const rejectionOf = (code: string, args?: object) => () =>
  Promise.reject([{ code, message: code, ...(args == null ? {} : { args }) }]);

const renderCard = async (draft: HeldDraftView) => {
  currentDraft = draft;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SWRConfig value={{ dedupingInterval: 0, provider: () => new Map() }}>
      {children}
    </SWRConfig>
  );
  const rendered = render(
    <HeldDraftCard draftId={DRAFT_ID} sendMessage={vi.fn()} />,
    { wrapper },
  );
  if (draft.state === 'held' || draft.state === 'proposing') {
    await screen.findByText(draft.summary);
  }
  return rendered;
};

const rowOf = (path: string): HTMLElement => {
  const row = screen.getByText(path).closest('li');
  if (row == null) {
    throw new Error(`No row for ${path}`);
  }
  return row;
};

const includeBoxOf = (path: string): HTMLInputElement => {
  const box = within(rowOf(path)).getAllByRole('checkbox')[0];
  if (!(box instanceof HTMLInputElement)) {
    throw new Error('not an input');
  }
  return box;
};

const proceedButton = () =>
  screen.getByRole('button', { name: 'change_proposal_chat.held.proceed' });

const acknowledgeBox = () =>
  screen.getByRole('checkbox', {
    name: 'change_proposal_chat.narrower_read.acknowledge',
  });

const proceed = async (): Promise<unknown> => {
  const before = confirmRequests().length;
  fireEvent.click(proceedButton());
  await waitFor(() => {
    expect(confirmRequests()).toHaveLength(before + 1);
  });
  return confirmRequests()[before];
};

describe('HeldDraftCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    confirmAnswers = [];
    mockedGet.mockImplementation(() =>
      Promise.resolve(responseOf({ draft: currentDraft })),
    );
    mockedPost.mockImplementation((url: string) => {
      if (url === '/ai-tools/suggest-path') {
        return Promise.resolve(responseOf({ suggestions }));
      }
      if (url.endsWith('/confirm')) {
        const answer = confirmAnswers.shift();
        return answer == null
          ? Promise.resolve(responseOf({ result: { proposalId: PROPOSAL_ID } }))
          : answer();
      }
      return Promise.resolve(responseOf({}));
    });
  });

  it('shows the summary, the hold reasons and the narrower pages', async () => {
    await renderCard(
      draftOf({ reasons: ['ai-suggested-target', 'narrower-read'] }),
    );

    expect(
      screen.getByText(HOLD_REASON_LABEL_KEYS['ai-suggested-target']),
    ).toBeTruthy();
    expect(
      screen.getByText(HOLD_REASON_LABEL_KEYS['narrower-read']),
    ).toBeTruthy();
    expect(screen.getByText(NARROWER_A.path)).toBeTruthy();
    expect(
      screen.getByText('change_proposal_chat.new_conversation_note'),
    ).toBeTruthy();
  });

  describe('AI suggestions', () => {
    it('marks an AI suggestion and leaves it out until the proposer selects it', async () => {
      await renderCard(
        draftOf({
          reasons: ['ai-suggested-target'],
          operations: [editOp('k1', '/a'), editOp('k2', '/b', true)],
          narrowerReadPages: [],
        }),
      );

      expect(
        within(rowOf('/b')).getByText('change_proposal_chat.ai_suggestion'),
      ).toBeTruthy();
      expect(
        within(rowOf('/a')).queryByText('change_proposal_chat.ai_suggestion'),
      ).toBeNull();
      expect(includeBoxOf('/a').checked).toBe(true);
      expect(includeBoxOf('/b').checked).toBe(false);

      expect(await proceed()).toHaveProperty('includeOperationKeys', ['k1']);
    });

    it('includes an AI suggestion once the proposer selects it', async () => {
      confirmAnswers.push(rejectionOf('core_unexpected_error'));
      await renderCard(
        draftOf({
          reasons: ['ai-suggested-target'],
          operations: [editOp('k1', '/a'), editOp('k2', '/b', true)],
          narrowerReadPages: [],
        }),
      );

      fireEvent.click(includeBoxOf('/b'));

      expect(await proceed()).toHaveProperty('includeOperationKeys', [
        'k1',
        'k2',
      ]);
    });

    it('cannot proceed with nothing selected', async () => {
      await renderCard(
        draftOf({
          reasons: ['ai-suggested-target'],
          operations: [editOp('k2', '/b', true)],
          narrowerReadPages: [],
        }),
      );

      expect(proceedButton()).toHaveProperty('disabled', true);
    });
  });

  describe('acknowledging the narrower pages', () => {
    it('requires the acknowledgement and sends the ids of the list on screen', async () => {
      await renderCard(
        draftOf({ narrowerReadPages: [NARROWER_A, NARROWER_B] }),
      );

      expect(proceedButton()).toHaveProperty('disabled', true);
      fireEvent.click(acknowledgeBox());

      expect(await proceed()).toHaveProperty('acknowledgedNarrowerReads', {
        pageIds: [NARROWER_A.pageId, NARROWER_B.pageId],
      });
    });

    it('requires the acknowledgement with an empty list when the read record is incomplete', async () => {
      await renderCard(
        draftOf({ reasons: ['read-record-incomplete'], narrowerReadPages: [] }),
      );

      expect(proceedButton()).toHaveProperty('disabled', true);
      fireEvent.click(acknowledgeBox());

      expect(await proceed()).toHaveProperty('acknowledgedNarrowerReads', {
        pageIds: [],
      });
    });

    it('asks for no acknowledgement when there is no list to check', async () => {
      await renderCard(
        draftOf({ reasons: ['ai-suggested-target'], narrowerReadPages: [] }),
      );

      expect(
        screen.queryByRole('checkbox', {
          name: 'change_proposal_chat.narrower_read.acknowledge',
        }),
      ).toBeNull();
      expect(await proceed()).not.toHaveProperty('acknowledgedNarrowerReads');
    });

    it('shows the new list and asks again when the server finds more narrower pages', async () => {
      confirmAnswers.push(
        rejectionOf('needs_reconfirmation', {
          narrowerReadPages: [NARROWER_A, NARROWER_B],
        }),
      );
      await renderCard(draftOf());

      fireEvent.click(acknowledgeBox());
      expect(await proceed()).toHaveProperty('acknowledgedNarrowerReads', {
        pageIds: [NARROWER_A.pageId],
      });

      expect(
        await screen.findByText('change_proposal_chat.held.reconfirm_notice'),
      ).toBeTruthy();
      expect(screen.getByText(NARROWER_B.path)).toBeTruthy();
      expect(acknowledgeBox()).toHaveProperty('checked', false);
      expect(proceedButton()).toHaveProperty('disabled', true);

      fireEvent.click(acknowledgeBox());
      expect(await proceed()).toHaveProperty('acknowledgedNarrowerReads', {
        pageIds: [NARROWER_A.pageId, NARROWER_B.pageId],
      });
    });
  });

  describe('placement', () => {
    const placementDraft = () =>
      draftOf({
        reasons: ['ai-suggested-target'],
        narrowerReadPages: [],
        operations: [
          createOp('c1', '/somewhere/new-page', false),
          createOp('c2', '/specified/child', true),
        ],
      });

    it('offers suggest-path candidates only for a create in an unspecified place', async () => {
      await renderCard(placementDraft());

      expect(
        await within(rowOf('/somewhere/new-page')).findByRole('radio', {
          name: /\/guides\//,
        }),
      ).toBeTruthy();
      expect(within(rowOf('/specified/child')).queryByRole('radio')).toBeNull();
      expect(mockedPost).toHaveBeenCalledWith('/ai-tools/suggest-path', {
        body: 'body of c1',
      });
    });

    it('sends the chosen parent path for the selected create', async () => {
      await renderCard(placementDraft());

      fireEvent.click(await screen.findByRole('radio', { name: /\/guides\// }));

      expect(await proceed()).toHaveProperty('placements', [
        { operationKey: 'c1', parentPath: '/guides/' },
      ]);
    });

    it('keeps the AI path when no candidate is chosen', async () => {
      await renderCard(placementDraft());
      await screen.findByRole('radio', { name: /\/guides\// });

      expect(await proceed()).not.toHaveProperty('placements');
    });

    it('drops the placement of a create the proposer left out', async () => {
      await renderCard(placementDraft());

      fireEvent.click(await screen.findByRole('radio', { name: /\/guides\// }));
      fireEvent.click(includeBoxOf('/somewhere/new-page'));

      const request = await proceed();
      expect(request).toHaveProperty('includeOperationKeys', ['c2']);
      expect(request).not.toHaveProperty('placements');
    });
  });

  describe('after proceeding', () => {
    it('switches to the Change Proposal it created', async () => {
      await renderCard(draftOf());

      fireEvent.click(acknowledgeBox());
      fireEvent.click(proceedButton());

      expect((await screen.findByTestId('proposal-card')).textContent).toBe(
        PROPOSAL_ID,
      );
      expect(screen.queryByText(currentDraft.summary)).toBeNull();
    });

    it('shows the Change Proposal when the draft was already proposed', async () => {
      await renderCard(draftOf({ state: 'proposed', proposalId: PROPOSAL_ID }));

      expect((await screen.findByTestId('proposal-card')).textContent).toBe(
        PROPOSAL_ID,
      );
    });

    it('lets the proposer proceed with a proposing draft, whose lease may have expired', async () => {
      await renderCard(draftOf({ state: 'proposing' }));

      fireEvent.click(acknowledgeBox());

      expect(proceedButton()).toHaveProperty('disabled', false);
    });

    it('says the draft is no longer waiting once it is cancelled', async () => {
      await renderCard(draftOf({ state: 'cancelled' }));

      expect(
        await screen.findByText('change_proposal_chat.confirm_error.not_held'),
      ).toBeTruthy();
      expect(screen.queryByRole('button')).toBeNull();
    });

    it('cancels the draft', async () => {
      await renderCard(draftOf());

      fireEvent.click(
        screen.getByRole('button', {
          name: 'change_proposal_chat.held.cancel',
        }),
      );

      await waitFor(() => {
        expect(mockedPost).toHaveBeenCalledWith(
          `/change-proposal-ai/drafts/${DRAFT_ID}/cancel`,
          {},
        );
      });
    });
  });

  describe('refusals', () => {
    it('shows the reason on the refused operation and lets the proposer leave it out', async () => {
      confirmAnswers.push(
        rejectionOf('target_unavailable', { operationKey: 'k2' }),
      );
      await renderCard(
        draftOf({
          reasons: ['ai-suggested-target'],
          narrowerReadPages: [],
          operations: [editOp('k1', '/a'), editOp('k2', '/b')],
        }),
      );

      await proceed();

      expect(
        await within(rowOf('/b')).findByText(
          'change_proposal_chat.confirm_error.target_unavailable',
        ),
      ).toBeTruthy();
      expect(
        within(rowOf('/a')).queryByText(
          'change_proposal_chat.confirm_error.target_unavailable',
        ),
      ).toBeNull();

      fireEvent.click(
        within(rowOf('/b')).getByRole('button', {
          name: 'change_proposal_chat.held.remove_and_proceed',
        }),
      );
      await waitFor(() => {
        expect(confirmRequests()).toHaveLength(2);
      });
      expect(confirmRequests()[1]).toHaveProperty('includeOperationKeys', [
        'k1',
      ]);
    });

    it('keeps the refused operation out when the proposer already unchecked it', async () => {
      confirmAnswers.push(
        rejectionOf('target_unavailable', { operationKey: 'k2' }),
      );
      await renderCard(
        draftOf({
          reasons: ['ai-suggested-target'],
          narrowerReadPages: [],
          operations: [editOp('k1', '/a'), editOp('k2', '/b')],
        }),
      );

      await proceed();
      const removeButton = await within(rowOf('/b')).findByRole('button', {
        name: 'change_proposal_chat.held.remove_and_proceed',
      });
      fireEvent.click(includeBoxOf('/b'));
      fireEvent.click(removeButton);

      await waitFor(() => {
        expect(confirmRequests()).toHaveLength(2);
      });
      expect(confirmRequests()[1]).toHaveProperty('includeOperationKeys', [
        'k1',
      ]);
    });

    it('offers to cancel and ask the AI again on the refused operation', async () => {
      confirmAnswers.push(
        rejectionOf('base_revision_changed', { operationKey: 'k1' }),
      );
      await renderCard(
        draftOf({ reasons: ['ai-suggested-target'], narrowerReadPages: [] }),
      );

      await proceed();
      fireEvent.click(
        await within(rowOf('/a')).findByRole('button', {
          name: 'change_proposal_chat.held.ask_ai_again',
        }),
      );

      await waitFor(() => {
        expect(mockedPost).toHaveBeenCalledWith(
          `/change-proposal-ai/drafts/${DRAFT_ID}/cancel`,
          {},
        );
      });
    });

    it('says the original proposal changed when core refuses the original', async () => {
      confirmAnswers.push(rejectionOf('based_on_operation_not_eligible'));
      await renderCard(
        draftOf({ reasons: ['ai-suggested-target'], narrowerReadPages: [] }),
      );

      await proceed();

      expect(
        await screen.findByText(
          'change_proposal_chat.confirm_error.based_on_operation_not_eligible',
        ),
      ).toBeTruthy();
    });

    it('shows a general failure for a code without its own message', async () => {
      confirmAnswers.push(rejectionOf('validation_failed'));
      await renderCard(
        draftOf({ reasons: ['ai-suggested-target'], narrowerReadPages: [] }),
      );

      await proceed();

      expect(
        await screen.findByText('change_proposal_chat.action_failed'),
      ).toBeTruthy();
    });
  });
});
