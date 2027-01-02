// @vitest-environment happy-dom

import type { ReactNode } from 'react';
import {
  act,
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
import {
  ACHIEVEMENT_LABEL_KEY,
  buildProposalHref,
  formatProposalShortId,
  OPERATION_REASON_LABEL_KEYS,
  OPERATION_STATUS_LABEL_KEYS,
  PROPOSAL_LIFECYCLE_LABEL_KEYS,
  PROPOSAL_LINK_LABEL_KEYS,
  REVERT_REFUSAL_REASON_LABEL_KEYS,
} from '~/features/change-proposal/client/shared';
import type {
  ApplyResult,
  ChangeProposalView,
  OperationView,
  RequesterProposalState,
  RevertResult,
} from '~/features/change-proposal/interfaces';

import type { AiRecordView } from '../../interfaces';
import { ProposalCard } from './ProposalCard';
import type { SendChatMessage } from './use-send-based-on-request';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { percent?: number; paths?: string }) => {
      if (options?.percent != null) {
        return `${key}:${options.percent}`;
      }
      return options?.paths == null ? key : `${key}${options.paths}`;
    },
  }),
}));

vi.mock('./OperationDiff', () => ({
  OperationDiff: () => <div data-testid="operation-diff" />,
}));

vi.mock('~/client/util/apiv3-client');
const mockedGet = vi.spyOn(apiv3Client, 'apiv3Get');
const mockedPost = vi.spyOn(apiv3Client, 'apiv3Post');
const mockedPut = vi.spyOn(apiv3Client, 'apiv3Put');

// Assigned after creation: overrides passed to mock() would be proxied deeply.
const responseOf = <T,>(data: T): AxiosResponse<T> =>
  Object.assign(mock<AxiosResponse<T>>(), { data });

const PROPOSAL_ID = '0123456789abcdef01234567';

const openState: RequesterProposalState = {
  lifecycle: 'open',
  perPageNotifications: { value: true, isEnabledBySettings: true },
};

const editOf = (
  key: string,
  path: string,
  overrides: Partial<OperationView> = {},
): OperationView => ({
  key,
  type: 'edit',
  status: 'pending',
  page: { id: `page-${key}`, path },
  ...overrides,
});

const proposalOf = (
  operations: readonly OperationView[],
  overrides: Partial<ChangeProposalView> = {},
): ChangeProposalView => ({
  id: PROPOSAL_ID,
  requester: { id: 'u1', username: 'alice', name: 'Alice' },
  entry: 'ai-chat',
  createdAt: '2026-12-01T00:00:00.000Z',
  status: 'pending',
  isRequester: true,
  viewerRole: 'requester',
  requesterState: openState,
  operations,
  ...overrides,
});

const record: AiRecordView = {
  proposalId: PROPOSAL_ID,
  summary: 'Fix the typos in the guides',
  modelLabel: 'model-x',
  thread: { id: 't1', isDeleted: false },
  readPages: [],
  createdAt: '2026-12-01T00:00:00.000Z',
};

let currentProposal: ChangeProposalView;

const proposalGets = () =>
  mockedGet.mock.calls.filter(([url]) => url.startsWith('/change-proposals/'));

const renderCard = async (
  proposal: ChangeProposalView,
  sendMessage = vi.fn<SendChatMessage>().mockResolvedValue(undefined),
) => {
  currentProposal = proposal;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SWRConfig value={{ dedupingInterval: 0, provider: () => new Map() }}>
      {children}
    </SWRConfig>
  );
  render(<ProposalCard proposalId={PROPOSAL_ID} sendMessage={sendMessage} />, {
    wrapper,
  });
  await screen.findAllByRole('listitem');
  return { sendMessage };
};

const rowOf = (index: number): HTMLElement =>
  screen.getAllByRole('listitem')[index];

const deferred = <T,>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

describe('ProposalCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGet.mockImplementation((url: string) =>
      Promise.resolve(
        url.startsWith('/change-proposal-ai/records/')
          ? responseOf({ record })
          : responseOf({ proposal: currentProposal }),
      ),
    );
  });

  it('shows one row per page with each operation status and the AI summary', async () => {
    await renderCard(
      proposalOf([
        editOf('k1', '/a'),
        editOf('k2', '/b', { status: 'applied' }),
      ]),
    );

    expect(
      within(rowOf(0)).getByText(OPERATION_STATUS_LABEL_KEYS.pending),
    ).toBeTruthy();
    expect(
      within(rowOf(1)).getByText(OPERATION_STATUS_LABEL_KEYS.applied),
    ).toBeTruthy();
    expect(await screen.findByText(record.summary)).toBeTruthy();
  });

  it('renders nothing when core does not show the proposal', async () => {
    mockedGet.mockRejectedValue([{ code: 'notfound', message: 'Not found' }]);
    const { container } = render(
      <SWRConfig value={{ dedupingInterval: 0, provider: () => new Map() }}>
        <ProposalCard proposalId={PROPOSAL_ID} sendMessage={vi.fn()} />
      </SWRConfig>,
    );

    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalled();
    });
    expect(container.textContent).toBe('');
  });

  describe('approving and skipping', () => {
    it('approves only the pending operations of the chosen page and shows the result on that row', async () => {
      const result: ApplyResult = {
        type: 'done',
        results: [{ key: 'k2', status: 'failed', reason: 'path-occupied' }],
      };
      mockedPost.mockResolvedValue(responseOf({ result }));
      await renderCard(proposalOf([editOf('k1', '/a'), editOf('k2', '/b')]));

      fireEvent.click(
        within(rowOf(1)).getByRole('button', {
          name: 'change_proposal_chat.approve',
        }),
      );

      await waitFor(() => {
        expect(
          within(rowOf(1)).getByText(
            OPERATION_REASON_LABEL_KEYS['path-occupied'],
          ),
        ).toBeTruthy();
      });
      expect(mockedPost).toHaveBeenCalledExactlyOnceWith(
        `/change-proposals/${PROPOSAL_ID}/approve`,
        { operationKeys: ['k2'] },
      );
      expect(
        within(rowOf(0)).queryByText(
          OPERATION_REASON_LABEL_KEYS['path-occupied'],
        ),
      ).toBeNull();
    });

    it('applies everything with "apply all"', async () => {
      mockedPost.mockResolvedValue(
        responseOf({ result: { type: 'done', results: [] } }),
      );
      await renderCard(proposalOf([editOf('k1', '/a'), editOf('k2', '/b')]));

      fireEvent.click(
        screen.getByRole('button', {
          name: 'change_proposal_chat.approve_all',
        }),
      );

      await waitFor(() => {
        expect(mockedPost).toHaveBeenCalledExactlyOnceWith(
          `/change-proposals/${PROPOSAL_ID}/approve`,
          {},
        );
      });
    });

    it('tells that applying is still in progress', async () => {
      mockedPost.mockResolvedValue(
        responseOf({ result: { type: 'in-progress' } }),
      );
      await renderCard(proposalOf([editOf('k1', '/a')]));

      fireEvent.click(
        screen.getByRole('button', {
          name: 'change_proposal_chat.approve_all',
        }),
      );

      expect(
        await screen.findByText('change_proposal_chat.apply_in_progress'),
      ).toBeTruthy();
    });

    it('skips the pending operations of the chosen page', async () => {
      mockedPost.mockResolvedValue(responseOf({}));
      await renderCard(proposalOf([editOf('k1', '/a'), editOf('k2', '/b')]));

      fireEvent.click(
        within(rowOf(0)).getByRole('button', {
          name: 'change_proposal_chat.skip',
        }),
      );

      await waitFor(() => {
        expect(mockedPost).toHaveBeenCalledExactlyOnceWith(
          `/change-proposals/${PROPOSAL_ID}/skip`,
          { operationKeys: ['k1'] },
        );
      });
    });

    it('discards the rest with "close without applying the rest"', async () => {
      mockedPost.mockResolvedValue(responseOf({}));
      await renderCard(proposalOf([editOf('k1', '/a')]));

      fireEvent.click(
        screen.getByRole('button', {
          name: 'change_proposal_chat.discard_rest',
        }),
      );

      await waitFor(() => {
        expect(mockedPost).toHaveBeenCalledExactlyOnceWith(
          `/change-proposals/${PROPOSAL_ID}/discard`,
          {},
        );
      });
    });

    it('offers "approve again" with the reason for an operation that went back to pending', async () => {
      await renderCard(
        proposalOf([editOf('k1', '/a', { reason: 'page-being-edited' })]),
      );

      const row = rowOf(0);
      expect(
        within(row).getByText(OPERATION_REASON_LABEL_KEYS['page-being-edited']),
      ).toBeTruthy();
      expect(
        within(row).getByRole('button', {
          name: 'change_proposal_chat.approve_again',
        }),
      ).toBeTruthy();
      expect(
        within(row).queryByRole('button', {
          name: 'change_proposal_chat.approve',
        }),
      ).toBeNull();
    });

    it('disables every button while a request is in flight', async () => {
      const pending = deferred<AxiosResponse<unknown>>();
      mockedPost.mockReturnValue(pending.promise);
      await renderCard(
        proposalOf([
          editOf('k1', '/a'),
          editOf('k2', '/b', {
            status: 'applied',
            revertability: { revertible: true },
          }),
        ]),
      );

      fireEvent.click(
        within(rowOf(0)).getByRole('button', {
          name: 'change_proposal_chat.approve',
        }),
      );

      await waitFor(() => {
        for (const button of screen.getAllByRole('button', {
          name: /^change_proposal_chat\./,
        })) {
          expect(button).toHaveProperty('disabled', true);
        }
      });
      expect(screen.getByRole('checkbox')).toHaveProperty('disabled', true);

      await act(async () => {
        pending.resolve(responseOf({ result: { type: 'done', results: [] } }));
        await pending.promise;
      });
      await waitFor(() => {
        expect(
          within(rowOf(0)).getByRole('button', {
            name: 'change_proposal_chat.approve',
          }),
        ).toHaveProperty('disabled', false);
      });
    });

    it('shows that the request was refused and reads the proposal again', async () => {
      mockedPost.mockRejectedValue([
        { code: 'not_open', message: 'Change proposal is no longer open' },
      ]);
      await renderCard(proposalOf([editOf('k1', '/a')]));
      const readsBefore = proposalGets().length;
      currentProposal = proposalOf([editOf('k1', '/a')], {
        requesterState: { ...openState, lifecycle: 'discarded' },
      });

      fireEvent.click(
        screen.getByRole('button', {
          name: 'change_proposal_chat.approve_all',
        }),
      );

      expect(
        await screen.findByText('change_proposal_chat.action_failed'),
      ).toBeTruthy();
      expect(
        screen.getByText('change_proposal_chat.action_error.not_open'),
      ).toBeTruthy();
      expect(proposalGets().length).toBeGreaterThan(readsBefore);
      await waitFor(() => {
        expect(
          screen.queryByRole('button', {
            name: 'change_proposal_chat.approve_all',
          }),
        ).toBeNull();
      });
    });
  });

  describe('reverting', () => {
    it('offers revert only on revertible operations and shows the reason on the others', async () => {
      await renderCard(
        proposalOf([
          editOf('k1', '/a', {
            status: 'applied',
            revertability: { revertible: true },
          }),
          editOf('k2', '/b', {
            status: 'applied',
            revertability: { revertible: false, reason: 'edited-after-apply' },
          }),
        ]),
      );

      expect(
        within(rowOf(0)).getByRole('button', {
          name: 'change_proposal_chat.revert',
        }),
      ).toBeTruthy();
      expect(
        within(rowOf(1)).queryByRole('button', {
          name: 'change_proposal_chat.revert',
        }),
      ).toBeNull();
      expect(
        within(rowOf(1)).getByText(
          REVERT_REFUSAL_REASON_LABEL_KEYS['edited-after-apply'],
        ),
      ).toBeTruthy();
      expect(
        screen.getByRole('button', { name: 'change_proposal_chat.revert_all' }),
      ).toBeTruthy();
    });

    it('shows each revert outcome on the row holding its key', async () => {
      const result: RevertResult = {
        revertProposalId: 'r1',
        operations: [
          { key: 'k3', outcome: 'skipped', reason: 'page-being-edited' },
          { key: 'k1', outcome: 'reverted' },
          {
            key: 'k2',
            outcome: 'revert-refused',
            reason: 'has-children',
          },
        ],
      };
      mockedPost.mockResolvedValue(responseOf({ result }));
      const applied = {
        status: 'applied',
        revertability: { revertible: true },
      } as const;
      await renderCard(
        proposalOf([
          editOf('k1', '/a', applied),
          editOf('k2', '/b', applied),
          editOf('k3', '/c', applied),
        ]),
      );

      fireEvent.click(
        screen.getByRole('button', { name: 'change_proposal_chat.revert_all' }),
      );

      await waitFor(() => {
        expect(
          within(rowOf(0)).getByText(OPERATION_STATUS_LABEL_KEYS.reverted),
        ).toBeTruthy();
      });
      expect(mockedPost).toHaveBeenCalledExactlyOnceWith(
        `/change-proposals/${PROPOSAL_ID}/revert`,
        {},
      );
      expect(
        within(rowOf(1)).getByText(
          REVERT_REFUSAL_REASON_LABEL_KEYS['has-children'],
        ),
      ).toBeTruthy();
      expect(
        within(rowOf(2)).getByText(
          OPERATION_REASON_LABEL_KEYS['page-being-edited'],
        ),
      ).toBeTruthy();
    });

    it('reverts a single operation with its key', async () => {
      mockedPost.mockResolvedValue(
        responseOf({
          result: { operations: [{ key: 'k1', outcome: 'reverted' }] },
        }),
      );
      await renderCard(
        proposalOf([
          editOf('k1', '/a', {
            status: 'applied',
            revertability: { revertible: true },
          }),
        ]),
      );

      fireEvent.click(
        within(rowOf(0)).getByRole('button', {
          name: 'change_proposal_chat.revert',
        }),
      );

      await waitFor(() => {
        expect(mockedPost).toHaveBeenCalledExactlyOnceWith(
          `/change-proposals/${PROPOSAL_ID}/revert`,
          { operationKeys: ['k1'] },
        );
      });
    });
  });

  describe('stale operations', () => {
    it('shows a stale operation as passed over and sends a follow-up request for that one operation', async () => {
      const { sendMessage } = await renderCard(
        proposalOf([
          editOf('k1', '/a', {
            status: 'stale',
            reason: 'base-revision-changed',
          }),
          editOf('k2', '/b', {
            status: 'stale',
            reason: 'base-revision-changed',
          }),
        ]),
      );

      expect(
        within(rowOf(0)).getByText(OPERATION_STATUS_LABEL_KEYS.stale),
      ).toBeTruthy();
      fireEvent.click(
        within(rowOf(0)).getByRole('button', {
          name: 'change_proposal_chat.recreate_with_ai',
        }),
      );

      await waitFor(() => {
        expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
          { text: 'change_proposal_chat.request.follow_up /a' },
          {
            body: {
              proposalBase: {
                proposalId: PROPOSAL_ID,
                relation: 'follow-up',
                operationKeys: ['k1'],
              },
            },
          },
        );
      });
    });
  });

  describe('a settled proposal', () => {
    it('shows "completed" with the achievement rate and no approve, skip or discard buttons', async () => {
      await renderCard(
        proposalOf(
          [
            editOf('k1', '/a', { status: 'applied' }),
            editOf('k2', '/b', {
              status: 'skipped',
              reason: 'skipped-by-requester',
            }),
          ],
          {
            requesterState: {
              ...openState,
              lifecycle: 'settled',
              achievement: { applied: 1, attempted: 2 },
            },
          },
        ),
      );

      expect(screen.getByText(`${ACHIEVEMENT_LABEL_KEY}:50`)).toBeTruthy();
      for (const name of [
        'change_proposal_chat.approve',
        'change_proposal_chat.approve_all',
        'change_proposal_chat.approve_again',
        'change_proposal_chat.skip',
        'change_proposal_chat.discard_rest',
      ]) {
        expect(screen.queryByRole('button', { name })).toBeNull();
      }
    });

    it('shows only "completed" when there is no achievement rate', async () => {
      await renderCard(
        proposalOf([editOf('k1', '/a', { status: 'skipped' })], {
          requesterState: {
            ...openState,
            lifecycle: 'settled',
            achievement: { applied: 0, attempted: 0 },
          },
        }),
      );

      expect(
        screen.getByText(PROPOSAL_LIFECYCLE_LABEL_KEYS.settled),
      ).toBeTruthy();
    });
  });

  describe('links', () => {
    it('links the original proposal and the follow-up and rework proposals to their detail pages', async () => {
      await renderCard(
        proposalOf(
          [
            editOf('k1', '/a', {
              status: 'applied',
              linkedProposals: [
                {
                  proposalId: 'aaaaaaaaaaaaaaaaaaaaaaa1',
                  relation: 'follow-up',
                },
                { proposalId: 'bbbbbbbbbbbbbbbbbbbbbbb2', relation: 'rework' },
              ],
            }),
          ],
          {
            basedOn: {
              proposalId: 'ccccccccccccccccccccccc3',
              relation: 'follow-up',
              operationKeys: ['x'],
            },
          },
        ),
      );

      const linkOf = (id: string) =>
        screen.getByRole('link', { name: formatProposalShortId(id) });
      expect(linkOf('ccccccccccccccccccccccc3').getAttribute('href')).toBe(
        buildProposalHref('ccccccccccccccccccccccc3'),
      );
      expect(
        screen.getByText(PROPOSAL_LINK_LABEL_KEYS['based-on'], {
          exact: false,
        }),
      ).toBeTruthy();
      const row = rowOf(0);
      expect(
        within(row)
          .getByRole('link', {
            name: formatProposalShortId('aaaaaaaaaaaaaaaaaaaaaaa1'),
          })
          .getAttribute('href'),
      ).toBe(buildProposalHref('aaaaaaaaaaaaaaaaaaaaaaa1'));
      expect(
        within(row)
          .getByRole('link', {
            name: formatProposalShortId('bbbbbbbbbbbbbbbbbbbbbbb2'),
          })
          .getAttribute('href'),
      ).toBe(buildProposalHref('bbbbbbbbbbbbbbbbbbbbbbb2'));
      expect(
        within(row).getByText(PROPOSAL_LINK_LABEL_KEYS['follow-up'], {
          exact: false,
        }),
      ).toBeTruthy();
      expect(
        within(row).getByText(PROPOSAL_LINK_LABEL_KEYS.rework, {
          exact: false,
        }),
      ).toBeTruthy();
    });

    it('tells that a rework proposal is not applied until it is approved', async () => {
      await renderCard(
        proposalOf([editOf('k1', '/a')], {
          basedOn: {
            proposalId: 'ccccccccccccccccccccccc3',
            relation: 'rework',
            operationKeys: ['x'],
          },
        }),
      );

      expect(
        screen.getByText('change_proposal_chat.rework.approval_note'),
      ).toBeTruthy();
      expect(
        within(rowOf(0)).getByRole('button', {
          name: 'change_proposal_chat.approve',
        }),
      ).toBeTruthy();
    });
  });

  describe('follow-up and rework requests', () => {
    it('offers a follow-up for the operations that were not applied and sends them as the original', async () => {
      const { sendMessage } = await renderCard(
        proposalOf(
          [
            editOf('k1', '/a', { status: 'applied' }),
            editOf('k2', '/b', { status: 'failed', reason: 'write-error' }),
            editOf('k3', '/c', {
              status: 'skipped',
              reason: 'skipped-by-requester',
            }),
            editOf('k4', '/d', {
              status: 'stale',
              reason: 'base-revision-changed',
            }),
          ],
          { requesterState: { ...openState, lifecycle: 'settled' } },
        ),
      );

      fireEvent.click(
        screen.getByRole('button', {
          name: 'change_proposal_chat.follow_up.button',
        }),
      );

      await waitFor(() => {
        expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
          { text: 'change_proposal_chat.request.follow_up /b /d' },
          {
            body: {
              proposalBase: {
                proposalId: PROPOSAL_ID,
                relation: 'follow-up',
                operationKeys: ['k2', 'k4'],
              },
            },
          },
        );
      });
    });

    it('does not offer a follow-up when every operation was applied or skipped on purpose', async () => {
      await renderCard(
        proposalOf(
          [
            editOf('k1', '/a', { status: 'applied' }),
            editOf('k2', '/b', {
              status: 'skipped',
              reason: 'skipped-by-requester',
            }),
          ],
          { requesterState: { ...openState, lifecycle: 'settled' } },
        ),
      );

      expect(
        screen.queryByRole('button', {
          name: 'change_proposal_chat.follow_up.button',
        }),
      ).toBeNull();
    });

    it('offers a rework only on applied and revert-refused operations, next to the refusal reason', async () => {
      const { sendMessage } = await renderCard(
        proposalOf(
          [
            editOf('k1', '/a', { status: 'applied' }),
            editOf('k2', '/b', {
              status: 'revert-refused',
              reason: 'edited-after-apply',
              revertability: {
                revertible: false,
                reason: 'edited-after-apply',
              },
            }),
            editOf('k3', '/c', { status: 'reverted' }),
            editOf('k4', '/d', { status: 'failed', reason: 'write-error' }),
          ],
          { requesterState: { ...openState, lifecycle: 'settled' } },
        ),
      );

      const reworkIn = (index: number) =>
        within(rowOf(index)).queryByRole('button', {
          name: 'change_proposal_chat.rework.button',
        });
      expect(reworkIn(0)).toBeTruthy();
      expect(reworkIn(1)).toBeTruthy();
      expect(reworkIn(2)).toBeNull();
      expect(reworkIn(3)).toBeNull();
      const refusalReason = within(rowOf(1)).getByText(
        REVERT_REFUSAL_REASON_LABEL_KEYS['edited-after-apply'],
      );
      expect(refusalReason.parentElement?.contains(reworkIn(1))).toBe(true);

      fireEvent.click(
        within(rowOf(1)).getByRole('button', {
          name: 'change_proposal_chat.rework.button',
        }),
      );

      await waitFor(() => {
        expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
          { text: 'change_proposal_chat.request.rework /b' },
          {
            body: {
              proposalBase: {
                proposalId: PROPOSAL_ID,
                relation: 'rework',
                operationKeys: ['k2'],
              },
            },
          },
        );
      });
    });
  });

  describe('per-page notifications', () => {
    it('shows the switch with its current value and help while the admin setting is on and the proposal is open', async () => {
      await renderCard(
        proposalOf([editOf('k1', '/a')], {
          requesterState: {
            lifecycle: 'open',
            perPageNotifications: { value: false, isEnabledBySettings: true },
          },
        }),
      );

      const toggle = screen.getByRole('checkbox', {
        name: 'change_proposal_chat.per_page_notifications.label',
      });
      expect(toggle).toHaveProperty('checked', false);
      expect(
        screen.getByText('change_proposal_chat.per_page_notifications.help'),
      ).toBeTruthy();
    });

    it('hides the switch when the admin setting is off', async () => {
      await renderCard(
        proposalOf([editOf('k1', '/a')], {
          requesterState: {
            lifecycle: 'open',
            perPageNotifications: { value: true, isEnabledBySettings: false },
          },
        }),
      );

      expect(screen.queryByRole('checkbox')).toBeNull();
    });

    it('hides the switch when the proposal is no longer open', async () => {
      await renderCard(
        proposalOf([editOf('k1', '/a', { status: 'applied' })], {
          requesterState: { ...openState, lifecycle: 'settled' },
        }),
      );

      expect(screen.queryByRole('checkbox')).toBeNull();
    });

    it('asks core once with the new value and keeps the other buttons disabled meanwhile', async () => {
      const pending = deferred<AxiosResponse<unknown>>();
      mockedPut.mockReturnValue(pending.promise);
      await renderCard(proposalOf([editOf('k1', '/a')]));

      fireEvent.click(screen.getByRole('checkbox'));

      await waitFor(() => {
        expect(
          screen.getByRole('button', {
            name: 'change_proposal_chat.approve_all',
          }),
        ).toHaveProperty('disabled', true);
      });
      expect(mockedPut).toHaveBeenCalledExactlyOnceWith(
        `/change-proposals/${PROPOSAL_ID}/per-page-notifications`,
        { enabled: false },
      );
      await act(async () => {
        pending.resolve(responseOf({}));
        await pending.promise;
      });
    });

    it('shows that the change was refused, with the reason core gave', async () => {
      mockedPut.mockRejectedValue([
        {
          code: 'user_not_allowed',
          message: 'This user may not change proposals',
        },
      ]);
      await renderCard(proposalOf([editOf('k1', '/a')]));

      fireEvent.click(screen.getByRole('checkbox'));

      expect(
        await screen.findByText(
          'change_proposal_chat.per_page_notifications.update_failed',
        ),
      ).toBeTruthy();
      expect(
        screen.getByText('change_proposal_chat.action_error.user_not_allowed'),
      ).toBeTruthy();
    });

    it('shows only the general message for a refusal code it does not know', async () => {
      mockedPut.mockRejectedValue([
        {
          code: 'unexpected_error',
          message: 'Unexpected change proposal error',
        },
      ]);
      await renderCard(proposalOf([editOf('k1', '/a')]));

      fireEvent.click(screen.getByRole('checkbox'));

      expect(
        await screen.findByText(
          'change_proposal_chat.per_page_notifications.update_failed',
        ),
      ).toBeTruthy();
      expect(
        screen.queryByText(/^change_proposal_chat\.action_error\./),
      ).toBeNull();
    });
  });
});
