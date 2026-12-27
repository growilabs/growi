// @vitest-environment happy-dom

import type { ReactNode } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'jotai';
import { SWRConfig } from 'swr';
import { mock } from 'vitest-mock-extended';

import * as apiv3Client from '~/client/util/apiv3-client';

import type { ChangeProposalView, OperationView } from '../../../../interfaces';
import {
  OPERATION_REASON_LABEL_KEYS,
  OPERATION_STATUS_LABEL_KEYS,
} from '../../../shared';
import { ChangeProposalDetail } from './ChangeProposalDetail';

const viewer = vi.hoisted(() => ({ isGuest: false, isReadOnly: false }));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/client/util/apiv3-client');
vi.mock('~/states/context', () => ({
  useIsGuestUser: () => viewer.isGuest,
  useIsReadOnlyUser: () => viewer.isReadOnly,
}));
vi.mock('~/stores/page-listing', () => ({ mutateRecentlyUpdated: vi.fn() }));
vi.mock('../../stores/use-swrx-revision-marks', () => ({
  mutateAllRevisionMarks: vi.fn(),
}));
vi.mock('../requester-action-slots', () => ({ REQUESTER_ACTION_SLOTS: {} }));
vi.mock('../requester-only-sections', () => ({ REQUESTER_ONLY_SECTIONS: {} }));
vi.mock('../OperationDiff', () => ({
  OperationDiff: ({ operation }: { operation: OperationView }) => (
    <div data-testid="diff">{operation.key}</div>
  ),
}));

const mockedGet = vi.spyOn(apiv3Client, 'apiv3Get');
const mockedPost = vi.spyOn(apiv3Client, 'apiv3Post');
const mockedPut = vi.spyOn(apiv3Client, 'apiv3Put');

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

const D = 'change_proposal_viewer.decision';
const APPROVE = `${D}.approve`;
const APPROVE_ALL = `${D}.approve_all`;
const SKIP = `${D}.skip`;
const DISCARD = `${D}.discard`;
const SWITCH = `${D}.per_page_notifications.label`;
const LABEL = 'change_proposal_viewer.per_page_notifications.enabled';
const OPERATIONS = 'change_proposal_viewer.detail.operations';

const pendingEdit = (key: string): OperationView => ({
  key,
  type: 'edit',
  status: 'pending',
  page: { id: `page-${key}`, path: `/${key}` },
  baseRevisionId: 'rev-base',
  baseIsLatest: true,
  proposedBody: 'new body',
});

const withStatus = (
  key: string,
  status: OperationView['status'],
  reason?: OperationView['reason'],
): OperationView => ({ ...pendingEdit(key), status, reason });

const createProposal = (
  operations: readonly OperationView[],
  overrides: Partial<ChangeProposalView> = {},
): ChangeProposalView => ({
  id: 'proposal',
  requester: { id: 'user-1', username: 'alice', name: 'Alice' },
  entry: 'mcp',
  createdAt: '2026-03-04T05:06:07.000Z',
  status: 'pending',
  isRequester: true,
  viewerRole: 'requester',
  requesterState: {
    lifecycle: 'open',
    achievement: { applied: 0, attempted: 0 },
    perPageNotifications: { value: true, isEnabledBySettings: true },
  },
  operations,
  ...overrides,
});

const serve = (proposal: ChangeProposalView): void => {
  mockedGet.mockImplementation(async () => buildResponse({ proposal }));
};

const wrapper = ({ children }: { children?: ReactNode }) => (
  <Provider>
    <SWRConfig
      value={{
        dedupingInterval: 0,
        revalidateOnFocus: false,
        shouldRetryOnError: false,
      }}
    >
      {children}
    </SWRConfig>
  </Provider>
);

let sequence = 0;

const open = async (proposal: ChangeProposalView) => {
  sequence += 1;
  serve(proposal);
  render(<ChangeProposalDetail proposalId={`detail-decision-${sequence}`} />, {
    wrapper,
  });
  await screen.findByText(OPERATIONS);
  return userEvent.setup();
};

const item = (path: string) => {
  const found = screen
    .getAllByTestId('change-proposal-operation')
    .find((element) => within(element).queryByText(path) != null);
  if (found == null) {
    throw new Error(`No operation for ${path}`);
  }
  return within(found);
};

const button = (name: string) => screen.queryByRole('button', { name });

describe('ChangeProposalDetail with decisions', () => {
  beforeEach(() => {
    viewer.isGuest = false;
    viewer.isReadOnly = false;
    mockedGet.mockReset();
    mockedPost.mockReset();
    mockedPost.mockResolvedValue(buildResponse({}));
    mockedPut.mockReset();
    mockedPut.mockResolvedValue(buildResponse({}));
  });

  describe('who is offered the controls', () => {
    it('offers the requester the controls and the pending diff', async () => {
      await open(createProposal([pendingEdit('a')]));

      for (const name of [APPROVE_ALL, DISCARD, APPROVE, SKIP]) {
        expect(button(name)).not.toBeNull();
      }
      expect(screen.getByTestId('diff').textContent).toBe('a');
    });

    it.each([
      { name: 'a read-only user', isReadOnly: true, isGuest: false },
      { name: 'a guest', isReadOnly: false, isGuest: true },
    ])('offers $name nothing', async ({ isReadOnly, isGuest }) => {
      Object.assign(viewer, { isReadOnly, isGuest });
      await open(createProposal([pendingEdit('a')]));

      for (const name of [APPROVE_ALL, DISCARD, APPROVE, SKIP]) {
        expect(button(name)).toBeNull();
      }
      expect(screen.queryByRole('switch')).toBeNull();
      expect(screen.queryByTestId('diff')).toBeNull();
    });

    it('offers another viewer nothing', async () => {
      await open(
        createProposal([pendingEdit('a')], {
          isRequester: false,
          viewerRole: 'other',
          requesterState: undefined,
        }),
      );
      expect(button(APPROVE_ALL)).toBeNull();
      expect(button(APPROVE)).toBeNull();
      expect(screen.queryByTestId('diff')).toBeNull();
    });

    it('tells that approving one also applies the others on the same page', async () => {
      const page = { id: 'shared', path: '/shared' };
      await open(
        createProposal([
          { ...pendingEdit('a'), page },
          { ...pendingEdit('b'), page },
          pendingEdit('c'),
        ]),
      );
      expect(screen.getAllByText(`${D}.grouped_notice`)).toHaveLength(2);
      expect(item('/c').queryByText(`${D}.grouped_notice`)).toBeNull();
    });
  });

  describe('per-page notifications', () => {
    it('shows the value once, as the switch, while it can be switched', async () => {
      await open(createProposal([pendingEdit('a')]));
      expect(screen.getByRole('switch', { name: SWITCH })).toBeTruthy();
      expect(screen.queryByText(LABEL)).toBeNull();
    });

    it('shows the value as text once the proposal is settled', async () => {
      await open(
        createProposal([withStatus('a', 'applied')], {
          requesterState: {
            lifecycle: 'settled',
            achievement: { applied: 1, attempted: 1 },
            perPageNotifications: { value: true, isEnabledBySettings: true },
          },
        }),
      );
      expect(screen.queryByRole('switch')).toBeNull();
      expect(screen.getByText(LABEL)).toBeTruthy();
    });
  });

  describe('outcome of an action', () => {
    it('shows the state core returns after an approve', async () => {
      const user = await open(
        createProposal([pendingEdit('a'), pendingEdit('b')]),
      );
      serve(createProposal([withStatus('a', 'applied'), pendingEdit('b')]));

      await user.click(item('/a').getByRole('button', { name: APPROVE }));

      await item('/a').findByText(OPERATION_STATUS_LABEL_KEYS.applied);
      expect(mockedPost.mock.calls.map(([, body]) => body)).toEqual([
        { operationKeys: ['a'] },
      ]);
      expect(item('/a').queryByRole('button', { name: APPROVE })).toBeNull();
      expect(item('/b').getByRole('button', { name: APPROVE })).toBeTruthy();
    });

    it('leaves the approve button with the reason when the page is being edited', async () => {
      const user = await open(createProposal([pendingEdit('a')]));
      serve(createProposal([withStatus('a', 'pending', 'page-being-edited')]));

      await user.click(item('/a').getByRole('button', { name: APPROVE }));

      await screen.findByText(OPERATION_REASON_LABEL_KEYS['page-being-edited']);
      expect(button(APPROVE)).not.toBeNull();
    });

    it.each([
      {
        name: 'the reason of a refusal',
        rejection: REFUSAL,
        message: `${D}.failure.reason.not_open`,
      },
      {
        name: 'that the outcome is unknown without an answer',
        rejection: NO_RESPONSE,
        message: `${D}.failure.no_response`,
      },
    ])('shows $name together with the current state', async ({
      rejection,
      message,
    }) => {
      const user = await open(createProposal([pendingEdit('a')]));
      mockedPost.mockRejectedValue(rejection);
      serve(createProposal([withStatus('a', 'skipped')]));

      await user.click(item('/a').getByRole('button', { name: APPROVE }));

      expect(await screen.findByText(message)).toBeTruthy();
      await item('/a').findByText(OPERATION_STATUS_LABEL_KEYS.skipped);
    });

    it('shows why it was refused to a reviewer who has just been removed', async () => {
      const asReviewer = {
        isRequester: false,
        viewerRole: 'reviewer',
        requesterState: undefined,
      } as const;
      const user = await open(
        createProposal(
          [withStatus('a', 'applied'), pendingEdit('b')],
          asReviewer,
        ),
      );
      mockedPost.mockRejectedValue([{ message: '', code: 'notfound' }]);
      serve(
        createProposal([withStatus('a', 'applied')], {
          ...asReviewer,
          viewerRole: 'other',
        }),
      );

      await user.click(item('/b').getByRole('button', { name: APPROVE }));

      await waitFor(() => expect(button(APPROVE_ALL)).toBeNull());
      expect(screen.getByRole('alert').textContent).toContain(
        `${D}.failure.reason.not_found`,
      );
    });

    it('keeps the previous display when the refetch fails too', async () => {
      const user = await open(createProposal([pendingEdit('a')]));
      mockedPost.mockRejectedValue(NO_RESPONSE);
      mockedGet.mockRejectedValue(NO_RESPONSE);

      await user.click(item('/a').getByRole('button', { name: APPROVE }));

      await screen.findByText(`${D}.failure.no_response`);
      await waitFor(() =>
        expect(button(APPROVE)?.getAttribute('aria-disabled')).toBe('false'),
      );
      expect(screen.getByText('/a')).toBeTruthy();
      expect(
        screen.queryByText('change_proposal_viewer.detail.error'),
      ).toBeNull();
    });

    it('takes no other action while one is running', async () => {
      const user = await open(
        createProposal([pendingEdit('a'), pendingEdit('b')]),
      );
      const request = Promise.withResolvers<ApiResponse>();
      mockedPost.mockReturnValue(request.promise);

      await user.click(item('/a').getByRole('button', { name: APPROVE }));
      await user.click(item('/b').getByRole('button', { name: APPROVE }));
      await user.click(item('/b').getByRole('button', { name: SKIP }));
      await user.click(screen.getByRole('button', { name: APPROVE_ALL }));
      await user.click(screen.getByRole('switch'));

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(mockedPost).toHaveBeenCalledTimes(1);
      expect(mockedPut).not.toHaveBeenCalled();
      await act(async () => request.resolve(buildResponse({})));
    });
  });

  describe('keyboard focus', () => {
    it.each([
      APPROVE,
      SKIP,
    ])('moves to the page of the operation when %s goes away', async (name) => {
      const user = await open(
        createProposal([pendingEdit('a'), pendingEdit('b')]),
      );
      serve(createProposal([withStatus('a', 'applied'), pendingEdit('b')]));

      await user.click(item('/a').getByRole('button', { name }));

      await waitFor(() =>
        expect(document.activeElement).toBe(
          item('/a').getByRole('heading', { name: '/a' }),
        ),
      );
    });

    it('stays on the button while it is still there', async () => {
      const user = await open(createProposal([pendingEdit('a')]));
      serve(createProposal([withStatus('a', 'pending', 'page-being-edited')]));

      await user.click(item('/a').getByRole('button', { name: APPROVE }));

      await screen.findByText(OPERATION_REASON_LABEL_KEYS['page-being-edited']);
      expect(document.activeElement).toBe(button(APPROVE));
    });

    it('is not taken from where the viewer has moved meanwhile', async () => {
      const user = await open(
        createProposal([pendingEdit('a'), pendingEdit('b')]),
      );
      const request = Promise.withResolvers<ApiResponse>();
      mockedPost.mockReturnValue(request.promise);
      serve(createProposal([withStatus('a', 'applied'), pendingEdit('b')]));
      await user.click(item('/a').getByRole('button', { name: APPROVE }));
      const other = item('/b').getByRole('button', { name: SKIP });
      act(() => other.focus());

      await act(async () => request.resolve(buildResponse({})));

      await item('/a').findByText(OPERATION_STATUS_LABEL_KEYS.applied);
      expect(document.activeElement).toBe(other);
    });

    it.each([
      APPROVE_ALL,
      DISCARD,
    ])('moves to the list of operations when %s ends them all', async (name) => {
      const user = await open(createProposal([pendingEdit('a')]));
      serve(createProposal([withStatus('a', 'applied')]));

      await user.click(screen.getByRole('button', { name }));
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name }));

      await item('/a').findByText(OPERATION_STATUS_LABEL_KEYS.applied);
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole('heading', { name: OPERATIONS }),
        ),
      );
    });
  });
});
