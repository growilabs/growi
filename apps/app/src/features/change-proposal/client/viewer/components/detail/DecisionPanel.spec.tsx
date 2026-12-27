// @vitest-environment happy-dom

import {
  cleanup,
  render,
  screen,
  waitForElementToBeRemoved,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mock } from 'vitest-mock-extended';

import type {
  ChangeProposalView,
  OperationView,
  RequesterProposalState,
} from '../../../../interfaces';
import type {
  DecisionFailure,
  ProposalDecision,
} from '../../stores/use-proposal-decision';
import { DecisionPanel } from './DecisionPanel';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const KEY = 'change_proposal_viewer.decision';
const APPROVE_ALL = `${KEY}.approve_all`;
const DISCARD = `${KEY}.discard`;
const SWITCH = `${KEY}.per_page_notifications.label`;

const pendingEdit: OperationView = {
  key: 'op-edit',
  type: 'edit',
  status: 'pending',
  page: { id: 'page-1', path: '/edited' },
  path: '/edited-recorded',
};
const pendingCreate: OperationView = {
  key: 'op-create',
  type: 'create',
  status: 'pending',
  path: '/created',
};
const pendingMove: OperationView = {
  key: 'op-move',
  type: 'move',
  status: 'pending',
  page: { id: 'page-3', path: '/move-from' },
  fromPath: '/move-from',
  toPath: '/move-to',
};
// Core returns no page once it is gone, and never a path for a move.
const moveOfGonePage: OperationView = {
  key: 'op-move-gone',
  type: 'move',
  status: 'pending',
  fromPath: '/gone-from',
  toPath: '/gone-to',
};
const awaitingApply: OperationView = {
  key: 'op-awaiting',
  type: 'edit',
  status: 'pending',
  page: { id: 'page-4', path: '/awaiting' },
  approval: {
    by: { id: 'user-1', username: 'alice', name: 'Alice' },
    at: '2026-01-01T00:00:00.000Z',
    channel: 'ui',
    byRequester: true,
  },
};
const applied: OperationView = {
  key: 'op-applied',
  type: 'edit',
  status: 'applied',
  page: { id: 'page-5', path: '/applied' },
};

const openState: RequesterProposalState = {
  lifecycle: 'open',
  perPageNotifications: { value: true, isEnabledBySettings: true },
};

const createProposal = (
  operations: readonly OperationView[],
  requesterState?: RequesterProposalState,
): ChangeProposalView => ({
  id: 'proposal-1',
  requester: { id: 'user-1', username: 'alice', name: 'Alice' },
  entry: 'mcp',
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'pending',
  isRequester: requesterState != null,
  viewerRole: requesterState != null ? 'requester' : 'reviewer',
  requesterState,
  operations,
});

const setup = ({
  operations = [pendingEdit],
  role = 'requester',
  requesterState = role === 'requester' ? openState : undefined,
  isBusy = false,
  failure = null,
}: {
  readonly operations?: readonly OperationView[];
  readonly role?: 'requester' | 'reviewer';
  readonly requesterState?: RequesterProposalState;
  readonly isBusy?: boolean;
  readonly failure?: DecisionFailure | null;
} = {}) => {
  const decision = mock<ProposalDecision>({ isBusy });
  // Assigned as is: a mock would wrap the object.
  Object.assign(decision, { failure });
  const panelOf = (shown: readonly OperationView[]) => (
    <DecisionPanel
      proposal={createProposal(shown, requesterState)}
      role={role}
      decision={decision}
    />
  );
  const { container, rerender } = render(panelOf(operations));
  return {
    decision,
    container,
    user: userEvent.setup(),
    refetchWith: (shown: readonly OperationView[]) => rerender(panelOf(shown)),
  };
};

const button = (name: string): HTMLButtonElement | null =>
  screen.queryByRole<HTMLButtonElement>('button', { name });
const notificationsSwitch = (): HTMLInputElement | null =>
  screen.queryByRole<HTMLInputElement>('switch', { name: SWITCH });

describe('DecisionPanel', () => {
  describe('whole-proposal controls', () => {
    it('offers apply all and discard to the requester', () => {
      setup();
      expect(button(APPROVE_ALL)).not.toBeNull();
      expect(button(DISCARD)).not.toBeNull();
    });

    it('offers only apply all to a reviewer', () => {
      setup({ role: 'reviewer' });
      expect(button(APPROVE_ALL)).not.toBeNull();
      expect(button(DISCARD)).toBeNull();
    });

    it('offers neither when nothing can be approved', () => {
      setup({ operations: [awaitingApply, applied] });
      expect(button(APPROVE_ALL)).toBeNull();
      expect(button(DISCARD)).toBeNull();
    });

    it.each([
      APPROVE_ALL,
      DISCARD,
    ])('does not open the confirmation of %s while an action is running', async (name) => {
      const { user } = setup({ isBusy: true });
      const target = screen.getByRole('button', { name });
      expect(target.getAttribute('aria-disabled')).toBe('true');
      await user.click(target);
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('shows that an action is running only while one is, even with only the switch', () => {
      setup({ isBusy: true, operations: [awaitingApply] });
      expect(screen.queryByRole('status')).not.toBeNull();
      cleanup();
      setup();
      expect(screen.queryByRole('status')).toBeNull();
    });
  });

  describe.each([
    {
      open: APPROVE_ALL,
      title: `${KEY}.approve_all_confirm.title`,
      description: `${KEY}.approve_all_confirm.description`,
      sent: 'approve' as const,
      args: ['all'],
      other: 'discard' as const,
      listed: ['/edited', '/created', '/move-from', '/gone-from'],
    },
    {
      open: DISCARD,
      title: `${KEY}.discard_confirm.title`,
      description: `${KEY}.discard_confirm.description`,
      sent: 'discard' as const,
      args: [],
      other: 'approve' as const,
      // An operation approved but not applied yet is given up as well.
      listed: ['/edited', '/created', '/move-from', '/gone-from', '/awaiting'],
    },
  ])('confirmation of $open', ({
    open,
    title,
    description,
    sent,
    args,
    other,
    listed,
  }) => {
    it('lists the paths of the operations it decides', async () => {
      const { user } = setup({
        operations: [
          pendingEdit,
          pendingCreate,
          pendingMove,
          moveOfGonePage,
          awaitingApply,
          applied,
        ],
      });
      await user.click(screen.getByRole('button', { name: open }));

      const dialog = within(await screen.findByRole('dialog'));
      expect(dialog.getByText(title)).toBeTruthy();
      expect(dialog.getByText(description)).toBeTruthy();
      expect(
        dialog.getAllByRole('listitem').map((item) => item.textContent),
      ).toEqual(listed);
    });

    it('drops a path that was applied elsewhere while it is open', async () => {
      const { user, refetchWith } = setup({
        operations: [pendingEdit, pendingCreate],
      });
      await user.click(screen.getByRole('button', { name: open }));
      const dialog = within(await screen.findByRole('dialog'));

      refetchWith([{ ...pendingEdit, status: 'applied' }, pendingCreate]);
      expect(
        dialog.getAllByRole('listitem').map((item) => item.textContent),
      ).toEqual(['/created']);
    });

    it('sends only after it is confirmed, and closes', async () => {
      const { decision, user } = setup();
      await user.click(screen.getByRole('button', { name: open }));
      const dialog = await screen.findByRole('dialog');
      expect(decision[sent]).not.toHaveBeenCalled();

      await user.click(within(dialog).getByRole('button', { name: open }));
      expect(decision[sent].mock.calls).toEqual([args]);
      expect(decision[other]).not.toHaveBeenCalled();
      await waitForElementToBeRemoved(() => screen.queryByRole('dialog'));
    });

    it('sends nothing when it is cancelled', async () => {
      const { decision, user } = setup();
      await user.click(screen.getByRole('button', { name: open }));
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitForElementToBeRemoved(() => screen.queryByRole('dialog'));

      expect(decision.approve).not.toHaveBeenCalled();
      expect(decision.discard).not.toHaveBeenCalled();
    });

    it('opens even while the failure of an earlier action is shown', async () => {
      const { user } = setup({ failure: { type: 'no-response' } });
      await user.click(screen.getByRole('button', { name: open }));
      expect(await screen.findByRole('dialog')).toBeTruthy();
    });
  });

  describe('per-page notifications', () => {
    it.each([true, false])('shows the value core returned (%s)', (value) => {
      setup({
        requesterState: {
          ...openState,
          perPageNotifications: { value, isEnabledBySettings: true },
        },
      });
      expect(notificationsSwitch()?.checked).toBe(value);
      expect(
        screen.getByText(`${KEY}.per_page_notifications.help`),
      ).toBeTruthy();
    });

    it('asks core for the opposite value and keeps showing the value of core', async () => {
      const { decision, user } = setup();
      await user.click(screen.getByRole('switch', { name: SWITCH }));
      expect(decision.setPerPageNotifications.mock.calls).toEqual([[false]]);
      expect(notificationsSwitch()?.checked).toBe(true);
    });

    it('asks nothing while an action is running, and keeps the focus', async () => {
      const { decision, user } = setup({ isBusy: true });
      const target = screen.getByRole('switch', { name: SWITCH });
      target.focus();
      await user.keyboard(' ');
      expect(document.activeElement).toBe(target);
      expect(decision.setPerPageNotifications).not.toHaveBeenCalled();
      expect(notificationsSwitch()?.checked).toBe(true);
    });

    it('is offered even when nothing can be approved', () => {
      setup({ operations: [awaitingApply] });
      expect(notificationsSwitch()).not.toBeNull();
    });

    it('is not offered when the admin setting is off', () => {
      setup({
        requesterState: {
          ...openState,
          perPageNotifications: { value: true, isEnabledBySettings: false },
        },
      });
      expect(notificationsSwitch()).toBeNull();
    });

    it('is not offered once the proposal is no longer open', () => {
      setup({ requesterState: { ...openState, lifecycle: 'settled' } });
      expect(notificationsSwitch()).toBeNull();
    });

    it('is not offered to a reviewer', () => {
      setup({ role: 'reviewer' });
      expect(notificationsSwitch()).toBeNull();
    });
  });

  describe('failure', () => {
    it.each([
      { reason: 'not-found', key: 'not_found' },
      { reason: 'not-open', key: 'not_open' },
      { reason: 'not-allowed', key: 'not_allowed' },
      { reason: 'unknown', key: 'unknown' },
    ] as const)('announces a refused decision with its reason ($reason)', ({
      reason,
      key,
    }) => {
      setup({ failure: { type: 'refused', action: 'decision', reason } });
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toContain(`${KEY}.failure.title.decision`);
      expect(alert.textContent).toContain(`${KEY}.failure.reason.${key}`);
    });

    it('names the notification setting when that is what was refused', () => {
      setup({
        failure: {
          type: 'refused',
          action: 'per-page-notifications',
          reason: 'not-open',
        },
      });
      expect(screen.getByRole('alert').textContent).toContain(
        `${KEY}.failure.title.per_page_notifications`,
      );
    });

    it('does not call an unanswered action failed', () => {
      setup({ failure: { type: 'no-response' } });
      const { textContent } = screen.getByRole('alert');
      expect(textContent).toContain(`${KEY}.failure.no_response`);
      expect(textContent).not.toContain(`${KEY}.failure.title`);
    });

    it('stays visible when nothing else is left to show', () => {
      setup({
        operations: [applied],
        role: 'reviewer',
        failure: { type: 'refused', action: 'decision', reason: 'not-open' },
      });
      expect(screen.getByRole('alert')).toBeTruthy();
    });
  });

  it('renders nothing when there is nothing to show', () => {
    const { container } = setup({ operations: [applied], role: 'reviewer' });
    expect(container.innerHTML).toBe('');
  });
});
