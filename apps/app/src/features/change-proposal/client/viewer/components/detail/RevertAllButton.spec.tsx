// @vitest-environment happy-dom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'jotai';

import type {
  ChangeProposalView,
  OperationView,
  RevertResult,
} from '../../../../interfaces';
import type { RevertActionResult } from '../../stores/proposal-actions';
import {
  refreshAfterPageChange,
  revertOperations,
} from '../../stores/proposal-actions';
import { useRevertAll } from '../../stores/use-revert-all';
import { RevertAllButton } from './RevertAllButton';

const mocks = vi.hoisted(() => ({
  useIsGuestUser: vi.fn<() => boolean>(),
  useIsReadOnlyUser: vi.fn<() => boolean>(),
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/states/context', () => ({
  useIsGuestUser: mocks.useIsGuestUser,
  useIsReadOnlyUser: mocks.useIsReadOnlyUser,
}));
vi.mock('../../stores/proposal-actions', () => ({
  revertOperations: vi.fn(),
  refreshAfterPageChange: vi.fn(),
}));

const BUTTON = 'change_proposal_viewer.revert_all.button';
const SUBMIT = 'change_proposal_viewer.revert_all.confirm_submit';
const CONFIRM_TITLE = 'change_proposal_viewer.revert_all.confirm_title';
const ERROR = 'change_proposal_viewer.revert_all.error';
const NO_RESPONSE = 'change_proposal_viewer.revert_all.no_response';

const revertibleEdit: OperationView = {
  key: 'op-edit',
  type: 'edit',
  status: 'applied',
  page: { id: 'page-1', path: '/edited' },
  path: '/edited-recorded',
  revertability: { revertible: true },
};
const notRevertible: OperationView = {
  key: 'op-blocked',
  type: 'edit',
  status: 'applied',
  page: { id: 'page-2', path: '/blocked' },
  revertability: { revertible: false, reason: 'edited-after-apply' },
};
const noJudgement: OperationView = {
  key: 'op-unjudged',
  type: 'create',
  status: 'reverted',
  path: '/unjudged',
};
const revertibleCreate: OperationView = {
  key: 'op-create',
  type: 'create',
  status: 'applied',
  path: '/created',
  revertability: { revertible: true },
};
const revertibleMove: OperationView = {
  key: 'op-move',
  type: 'move',
  status: 'applied',
  fromPath: '/from',
  toPath: '/to',
  revertability: { revertible: true },
};

const createProposal = (
  operations: readonly OperationView[],
): ChangeProposalView => ({
  id: 'proposal-1',
  requester: { id: 'user-1', username: 'alice', name: 'Alice' },
  entry: 'ai-chat',
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'applied',
  isRequester: false,
  viewerRole: 'other',
  operations,
});

const Inner = ({
  operations,
}: {
  readonly operations: readonly OperationView[];
}) => {
  const revertAll = useRevertAll('proposal-1');
  return (
    <>
      <RevertAllButton
        proposal={createProposal(operations)}
        revertAll={revertAll}
      />
      <output data-testid="last-run">
        {JSON.stringify(revertAll.lastRun)}
      </output>
    </>
  );
};
const Subject = (props: { readonly operations: readonly OperationView[] }) => (
  <Provider>
    <Inner {...props} />
  </Provider>
);
const getLastRun = (): unknown =>
  JSON.parse(screen.getByTestId('last-run').textContent ?? '');

const result: RevertResult = {
  revertProposalId: 'revert-1',
  operations: [{ key: 'op-edit', outcome: 'reverted' }],
};

const deferred = (): {
  readonly promise: Promise<RevertActionResult>;
  readonly resolve: (value: RevertActionResult) => void;
} => {
  let resolve: (value: RevertActionResult) => void = () => {};
  const promise = new Promise<RevertActionResult>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

describe('RevertAllButton', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.useIsGuestUser.mockReturnValue(false);
    mocks.useIsReadOnlyUser.mockReturnValue(false);
  });

  describe('visibility', () => {
    it('is hidden when no operation is revertible', () => {
      render(<Subject operations={[notRevertible, noJudgement]} />);
      expect(screen.queryByRole('button', { name: BUTTON })).toBeNull();
    });

    it('is hidden from a guest', () => {
      mocks.useIsGuestUser.mockReturnValue(true);
      render(<Subject operations={[revertibleEdit]} />);
      expect(screen.queryByRole('button', { name: BUTTON })).toBeNull();
    });

    it('is hidden from a read-only user', () => {
      mocks.useIsReadOnlyUser.mockReturnValue(true);
      render(<Subject operations={[revertibleEdit]} />);
      expect(screen.queryByRole('button', { name: BUTTON })).toBeNull();
    });

    it('is shown when other operations are not revertible or carry no judgement', () => {
      render(
        <Subject operations={[notRevertible, noJudgement, revertibleEdit]} />,
      );
      expect(screen.getByRole('button', { name: BUTTON })).toBeTruthy();
    });
  });

  describe('confirmation', () => {
    it('lists the paths of only the revertible operations', async () => {
      const user = userEvent.setup();
      render(
        <Subject
          operations={[
            revertibleEdit,
            notRevertible,
            revertibleCreate,
            revertibleMove,
          ]}
        />,
      );
      await user.click(screen.getByRole('button', { name: BUTTON }));

      expect(await screen.findByText(CONFIRM_TITLE)).toBeTruthy();
      expect(screen.getByText('/edited')).toBeTruthy();
      expect(screen.getByText('/created')).toBeTruthy();
      expect(screen.getByText('/to')).toBeTruthy();
      expect(screen.queryByText('/blocked')).toBeNull();
      expect(screen.queryByText('/edited-recorded')).toBeNull();
    });

    it('sends nothing when the viewer cancels', async () => {
      const user = userEvent.setup();
      render(<Subject operations={[revertibleEdit]} />);
      await user.click(screen.getByRole('button', { name: BUTTON }));
      await user.click(await screen.findByRole('button', { name: 'Cancel' }));

      await waitFor(() => {
        expect(screen.queryByText(CONFIRM_TITLE)).toBeNull();
      });
      expect(revertOperations).not.toHaveBeenCalled();
    });

    it('keeps the paths while the dialog fades out, and sends nothing from there', async () => {
      const user = userEvent.setup();
      render(<Subject operations={[revertibleEdit]} />);
      await user.click(screen.getByRole('button', { name: BUTTON }));
      const submit = await screen.findByRole('button', { name: SUBMIT });

      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(screen.getByText('/edited')).toBeTruthy();
      fireEvent.click(submit);
      expect(revertOperations).not.toHaveBeenCalled();
    });
  });

  describe('sending', () => {
    it('sends the keys of only the revertible operations and keeps the result', async () => {
      vi.mocked(revertOperations).mockResolvedValue({ type: 'done', result });
      const user = userEvent.setup();
      render(
        <Subject
          operations={[
            revertibleEdit,
            notRevertible,
            noJudgement,
            revertibleCreate,
          ]}
        />,
      );
      await user.click(screen.getByRole('button', { name: BUTTON }));
      await user.click(await screen.findByRole('button', { name: SUBMIT }));

      expect(revertOperations).toHaveBeenCalledTimes(1);
      expect(revertOperations).toHaveBeenCalledWith('proposal-1', [
        'op-edit',
        'op-create',
      ]);
      await waitFor(() =>
        expect(getLastRun()).toEqual({
          result,
          sentKeys: ['op-edit', 'op-create'],
          targets: [
            { key: 'op-edit', path: '/edited' },
            { key: 'op-create', path: '/created' },
          ],
        }),
      );
    });

    it('sends once and disables the buttons while sending', async () => {
      const pending = deferred();
      vi.mocked(revertOperations).mockReturnValue(pending.promise);
      const user = userEvent.setup();
      render(<Subject operations={[revertibleEdit]} />);
      await user.click(screen.getByRole('button', { name: BUTTON }));
      const submit = await screen.findByRole('button', { name: SUBMIT });

      fireEvent.click(submit);
      fireEvent.click(submit);

      expect(revertOperations).toHaveBeenCalledTimes(1);
      await waitFor(() => {
        expect(submit.hasAttribute('disabled')).toBe(true);
      });
      const opener = screen
        .getAllByRole('button', { name: BUTTON, hidden: true })
        .at(0);
      expect(opener?.hasAttribute('disabled')).toBe(true);

      pending.resolve({ type: 'done', result });
      await waitFor(() => {
        expect(screen.queryByText(CONFIRM_TITLE)).toBeNull();
      });
    });

    const send = async (outcome: RevertActionResult): Promise<void> => {
      vi.mocked(revertOperations).mockResolvedValue(outcome);
      const user = userEvent.setup();
      render(<Subject operations={[revertibleEdit]} />);
      await user.click(screen.getByRole('button', { name: BUTTON }));
      await user.click(await screen.findByRole('button', { name: SUBMIT }));
    };

    it('says the revert failed, leaving the display as it is, when core refuses', async () => {
      await send({ type: 'refused' });

      expect(await screen.findByText(ERROR)).toBeTruthy();
      expect(screen.queryByText(NO_RESPONSE)).toBeNull();
      expect(refreshAfterPageChange).not.toHaveBeenCalled();
      expect(getLastRun()).toBeNull();
    });

    it('says the result is unknown and stays disabled until the refresh ends when no answer arrives', async () => {
      const refresh = Promise.withResolvers<void>();
      vi.mocked(refreshAfterPageChange).mockReturnValue(refresh.promise);
      await send({ type: 'no-response' });

      expect(await screen.findByText(NO_RESPONSE)).toBeTruthy();
      expect(screen.queryByText(ERROR)).toBeNull();
      expect(refreshAfterPageChange).toHaveBeenCalledWith('proposal-1');
      const opener = screen.getByText(BUTTON).closest('button');
      expect(opener?.disabled).toBe(true);

      refresh.reject(new Error('offline'));

      await waitFor(() => expect(opener?.disabled).toBe(false));
      expect(screen.getByText(NO_RESPONSE)).toBeTruthy();
      expect(getLastRun()).toBeNull();
    });
  });
});
