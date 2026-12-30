// Proves the disconnect confirmation: it names the connection, calls the
// disconnect API only on the confirm action, separates what is deleted / what
// remains / what to note, locks closing while the call is in flight, and on
// failure keeps the modal open with an alert made of a fixed-key sentence.

import { ErrorV3 } from '@growi/core/dist/models';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  unpairRelationFor: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('../api', () => ({
  unpairRelationFor: mocks.unpairRelationFor,
}));

vi.mock('~/client/util/toastr', () => ({
  toastSuccess: mocks.toastSuccess,
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      options?.name != null ? `${key}:${options.name}` : key,
  }),
}));

import { DisconnectModal } from './DisconnectModal';

const KEY = 'chat_integration.disconnect';

const renderModal = () => {
  const onClose = vi.fn();
  const onDisconnected = vi.fn();
  render(
    <DisconnectModal
      isOpen
      relationId="rel1"
      name="Acme Workspace"
      onClose={onClose}
      onDisconnected={onDisconnected}
    />,
  );
  return { onClose, onDisconnected };
};

const confirmButton = () =>
  screen.getByRole('button', { name: `${KEY}.confirm` });
const cancelButton = () =>
  screen.getByRole('button', { name: `${KEY}.cancel` });

describe('DisconnectModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.unpairRelationFor.mockResolvedValue(undefined);
  });

  it('names the connection in the title and calls nothing until confirmed', () => {
    renderModal();

    expect(
      screen.getByText(`${KEY}.title:Acme Workspace`, { exact: false }),
    ).toBeTruthy();
    expect(mocks.unpairRelationFor).not.toHaveBeenCalled();
  });

  it('separates what is deleted, what remains, and what to note under three headings', () => {
    renderModal();

    for (const section of ['deleted', 'remain', 'notes']) {
      expect(
        screen.getByRole('heading', { name: `${KEY}.${section}.heading` }),
      ).toBeTruthy();
    }
  });

  it('closes without disconnecting when cancelled', async () => {
    const user = userEvent.setup();
    const { onClose, onDisconnected } = renderModal();

    await user.click(cancelButton());

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDisconnected).not.toHaveBeenCalled();
    expect(mocks.unpairRelationFor).not.toHaveBeenCalled();
  });

  it('disconnects the given relation on confirm, then closes and asks for the list to be reloaded', async () => {
    const user = userEvent.setup();
    const { onClose, onDisconnected } = renderModal();

    await user.click(confirmButton());

    await waitFor(() => expect(onDisconnected).toHaveBeenCalledTimes(1));
    expect(mocks.unpairRelationFor).toHaveBeenCalledWith('rel1');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.toastSuccess).toHaveBeenCalledWith(`${KEY}.success`);
  });

  describe('while the request is in flight', () => {
    it('disables cancel and confirm, and a second confirm click does not call twice', async () => {
      let resolve: () => void = () => {};
      mocks.unpairRelationFor.mockReturnValue(
        new Promise<void>((r) => {
          resolve = r;
        }),
      );
      const user = userEvent.setup();
      const { onClose } = renderModal();

      await user.click(confirmButton());

      await waitFor(() =>
        expect(cancelButton().hasAttribute('disabled')).toBe(true),
      );
      expect(confirmButton().hasAttribute('disabled')).toBe(true);
      await user.click(confirmButton());
      await user.click(cancelButton());
      expect(mocks.unpairRelationFor).toHaveBeenCalledTimes(1);
      expect(onClose).not.toHaveBeenCalled();

      resolve();
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });
  });

  describe('when the disconnect fails', () => {
    it('shows an alert inside the modal and keeps it open', async () => {
      mocks.unpairRelationFor.mockRejectedValue([
        new ErrorV3('raw server english', 'some-unknown-code'),
      ]);
      const user = userEvent.setup();
      const { onClose, onDisconnected } = renderModal();

      await user.click(confirmButton());

      const dialog = await screen.findByRole('dialog');
      const alert = await within(dialog).findByRole('alert');
      expect(alert.textContent).toBe(`${KEY}.failure.generic`);
      expect(alert.textContent).not.toContain('raw server english');
      expect(onClose).not.toHaveBeenCalled();
      expect(onDisconnected).not.toHaveBeenCalled();
      expect(confirmButton().hasAttribute('disabled')).toBe(false);
      expect(cancelButton().hasAttribute('disabled')).toBe(false);
    });

    it('explains a relation that is already gone with its own sentence', async () => {
      mocks.unpairRelationFor.mockRejectedValue([
        new ErrorV3('Relation is not found', 'relation-not-found'),
      ]);
      const user = userEvent.setup();
      renderModal();

      await user.click(confirmButton());

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(`${KEY}.failure.relation_not_found`);
    });

    it('falls back to the generic sentence when the failure carries no error code', async () => {
      mocks.unpairRelationFor.mockRejectedValue(new Error('network down'));
      const user = userEvent.setup();
      renderModal();

      await user.click(confirmButton());

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(`${KEY}.failure.generic`);
    });

    it('clears the alert when a new attempt begins', async () => {
      mocks.unpairRelationFor.mockRejectedValueOnce([
        new ErrorV3('boom', 'some-unknown-code'),
      ]);
      let resolve: () => void = () => {};
      mocks.unpairRelationFor.mockReturnValueOnce(
        new Promise<void>((r) => {
          resolve = r;
        }),
      );
      const user = userEvent.setup();
      const { onClose } = renderModal();

      await user.click(confirmButton());
      await screen.findByRole('alert');
      await user.click(confirmButton());

      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      resolve();
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('does not show the previous failure when the modal is reopened', async () => {
      mocks.unpairRelationFor.mockRejectedValue([
        new ErrorV3('boom', 'some-unknown-code'),
      ]);
      const user = userEvent.setup();
      const props = {
        relationId: 'rel1',
        name: 'Acme Workspace',
        onClose: vi.fn(),
        onDisconnected: vi.fn(),
      };
      const { rerender } = render(<DisconnectModal isOpen {...props} />);
      await user.click(confirmButton());
      await screen.findByRole('alert');

      rerender(<DisconnectModal isOpen={false} {...props} />);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      rerender(<DisconnectModal isOpen {...props} />);

      await screen.findByRole('dialog');
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });
});
