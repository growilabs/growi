// @vitest-environment happy-dom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ConfirmOperationsModal } from './ConfirmOperationsModal';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const targets = [
  { key: 'op-1', path: '/first' },
  { key: 'op-2' },
  { key: 'op-3', path: '/third' },
];

type RenderOptions = {
  isSending?: boolean;
  confirmKind?: 'danger' | 'primary';
};

const setup = ({
  isSending = false,
  confirmKind = 'danger',
}: RenderOptions = {}) => {
  const onCancel = vi.fn();
  const onConfirm = vi.fn();
  const modalOf = (isOpen: boolean) => (
    <ConfirmOperationsModal
      isOpen={isOpen}
      title="the title"
      description="the description"
      targets={targets}
      confirmLabel="the confirm"
      confirmKind={confirmKind}
      isSending={isSending}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
  const { rerender } = render(modalOf(true));
  return { onCancel, onConfirm, close: () => rerender(modalOf(false)) };
};

describe('ConfirmOperationsModal', () => {
  it('shows the title, the description and every target path', () => {
    setup();

    expect(screen.getByText('the title')).toBeInTheDocument();
    expect(screen.getByText('the description')).toBeInTheDocument();
    expect(screen.getByText('/first')).toBeInTheDocument();
    expect(screen.getByText('/third')).toBeInTheDocument();
  });

  it('shows the page-gone text for a target without a path', () => {
    setup();

    expect(
      screen.getByText('change_proposal_viewer.operation.page_gone'),
    ).toBeInTheDocument();
  });

  it('renders nothing while closed', () => {
    render(
      <ConfirmOperationsModal
        isOpen={false}
        title="the title"
        description="the description"
        targets={targets}
        confirmLabel="the confirm"
        confirmKind="danger"
        isSending={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.queryByText('the title')).not.toBeInTheDocument();
  });

  it('calls onConfirm when the confirm button is pressed', async () => {
    const { onCancel, onConfirm } = setup();

    await userEvent.click(screen.getByRole('button', { name: 'the confirm' }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('does not confirm again while it fades out', () => {
    const { onConfirm, close } = setup();
    const confirm = screen.getByRole('button', { name: 'the confirm' });

    close();
    fireEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('is announced by its title', () => {
    setup();
    expect(screen.getByRole('dialog', { name: 'the title' })).toBeTruthy();
  });

  it('calls onCancel when the cancel button is pressed', async () => {
    const { onCancel, onConfirm } = setup();

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('calls onCancel when closed with the header close button or Esc', async () => {
    const { onCancel } = setup();

    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.keyUp(screen.getByRole('dialog'), {
      key: 'Escape',
      code: 'Escape',
      keyCode: 27,
    });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it('puts the first focus on Cancel', async () => {
    setup();

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus(),
    );
  });

  it('styles the confirm button by its kind', () => {
    const { unmount } = render(
      <ConfirmOperationsModal
        isOpen
        title="t"
        description="d"
        targets={targets}
        confirmLabel="danger-confirm"
        confirmKind="danger"
        isSending={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    const danger = screen.getByRole('button', { name: 'danger-confirm' });
    expect(danger).toHaveClass('btn-danger');
    expect(danger).not.toHaveClass('btn-primary');
    unmount();

    setup({ confirmKind: 'primary' });
    const primary = screen.getByRole('button', { name: 'the confirm' });
    expect(primary).toHaveClass('btn-primary');
    expect(primary).not.toHaveClass('btn-danger');
  });

  describe('while sending', () => {
    it('takes no press on either button, keeps the focus and shows a spinner', async () => {
      const { onCancel, onConfirm } = setup({ isSending: true });
      const user = userEvent.setup();

      for (const name of ['Cancel', 'the confirm']) {
        const target = screen.getByRole('button', { name });
        target.focus();
        await user.keyboard('{Enter}');
        expect(target).toHaveFocus();
        expect(target).toBeEnabled();
        expect(target).toHaveAttribute('aria-disabled', 'true');
      }
      expect(onCancel).not.toHaveBeenCalled();
      expect(onConfirm).not.toHaveBeenCalled();
      expect(
        screen
          .getByRole('button', { name: 'the confirm' })
          .querySelector('.spinner-border'),
      ).not.toBeNull();
    });

    it('does not close from the header close button, Esc or the backdrop', async () => {
      const { onCancel } = setup({ isSending: true });

      await userEvent.click(screen.getByRole('button', { name: 'Close' }));
      fireEvent.keyUp(screen.getByRole('dialog'), {
        key: 'Escape',
        code: 'Escape',
        keyCode: 27,
      });
      const backdrop = document.querySelector('.modal');
      if (backdrop == null) {
        throw new Error('modal wrapper not found');
      }
      fireEvent.mouseDown(backdrop);
      fireEvent.click(backdrop);

      expect(onCancel).not.toHaveBeenCalled();
      expect(screen.getByText('the title')).toBeInTheDocument();
    });
  });

  it('closes from the backdrop when not sending', () => {
    const { onCancel } = setup();
    const backdrop = document.querySelector('.modal');
    if (backdrop == null) {
      throw new Error('modal wrapper not found');
    }

    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);

    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
