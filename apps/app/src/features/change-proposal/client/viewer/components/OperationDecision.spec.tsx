// @vitest-environment happy-dom

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mock } from 'vitest-mock-extended';

import type { OperationView } from '../../../interfaces';
import type { ProposalDecision } from '../stores/use-proposal-decision';
import { OperationDecision } from './OperationDecision';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const APPROVE = 'change_proposal_viewer.decision.approve';
const SKIP = 'change_proposal_viewer.decision.skip';
const STALE = 'change_proposal_viewer.decision.stale_notice';
const GROUPED = 'change_proposal_viewer.decision.grouped_notice';
const AWAITING = 'change_proposal_viewer.decision.awaiting_apply';

const operation: OperationView = {
  key: 'op-1',
  type: 'edit',
  status: 'pending',
  page: { id: 'page-1', path: '/edited' },
  baseIsLatest: true,
};

type Props = Parameters<typeof OperationDecision>[0];

const setup = (overrides: Partial<Props> = {}, isBusy = false) => {
  const decision = mock<ProposalDecision>({ isBusy });
  const props: Props = {
    operation,
    state: 'approvable',
    role: 'requester',
    approvesSamePage: false,
    titleId: 'title-1',
    decision,
    ...overrides,
  };
  const view = render(<OperationDecision {...props} />);
  return { decision, view, user: userEvent.setup() };
};

const button = (name: string): HTMLButtonElement | null =>
  screen.queryByRole<HTMLButtonElement>('button', { name });

describe('OperationDecision', () => {
  describe('controls by role', () => {
    it('offers approve and skip to the requester', () => {
      setup();
      expect(button(APPROVE)).not.toBeNull();
      expect(button(SKIP)).not.toBeNull();
    });

    it('offers only approve to a reviewer', () => {
      setup({ role: 'reviewer' });
      expect(button(APPROVE)).not.toBeNull();
      expect(button(SKIP)).toBeNull();
    });
  });

  describe('sending', () => {
    it('approves only this operation, without a confirmation', async () => {
      const { decision, user } = setup();
      await user.click(screen.getByRole('button', { name: APPROVE }));
      expect(decision.approve.mock.calls).toEqual([[['op-1']]]);
      expect(decision.skip).not.toHaveBeenCalled();
    });

    it('skips only this operation, without a confirmation', async () => {
      const { decision, user } = setup();
      await user.click(screen.getByRole('button', { name: SKIP }));
      expect(decision.skip.mock.calls).toEqual([[['op-1']]]);
      expect(decision.approve).not.toHaveBeenCalled();
    });

    it.each([
      APPROVE,
      SKIP,
    ])('sends nothing from %s while an action is running, and keeps the focus', async (name) => {
      const { decision, user } = setup({}, true);
      const target = screen.getByRole('button', { name });
      expect(target.getAttribute('aria-disabled')).toBe('true');

      target.focus();
      await user.keyboard('{Enter}');
      expect(decision.approve).not.toHaveBeenCalled();
      expect(decision.skip).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(target);
    });
  });

  describe('notices', () => {
    it.each([
      { baseIsLatest: false, isShown: true },
      { baseIsLatest: true, isShown: false },
      // Core cannot tell, for example when the page is gone.
      { baseIsLatest: undefined, isShown: false },
    ])('warns about a changed page only when core says so ($baseIsLatest)', ({
      baseIsLatest,
      isShown,
    }) => {
      setup({ operation: { ...operation, baseIsLatest } });
      expect(screen.queryByText(STALE) != null).toBe(isShown);
    });

    it.each([
      true,
      false,
    ])('tells that the same page is applied together only when it is (%s)', (approvesSamePage) => {
      setup({ approvesSamePage });
      expect(screen.queryByText(GROUPED) != null).toBe(approvesSamePage);
    });
  });

  describe('approved and waiting to be applied', () => {
    it('shows that it is waiting, in place of the controls and their notices', () => {
      setup({
        state: 'awaiting-apply',
        operation: { ...operation, baseIsLatest: false },
        approvesSamePage: true,
      });
      expect(screen.getByText(AWAITING)).toBeTruthy();
      expect(screen.queryAllByRole('button')).toEqual([]);
      expect(screen.queryByText(STALE)).toBeNull();
      expect(screen.queryByText(GROUPED)).toBeNull();
    });
  });
});
