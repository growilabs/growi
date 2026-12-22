import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ post: vi.fn() }));

vi.mock('~/client/util/apiv3-client', () => ({ apiv3Post: mocks.post }));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { ReconcileTriggerModal } from './ReconcileTriggerModal';

/** What the shared apiv3 client throws: the `errors` of the response body. */
const rejection = (code: string): unknown[] => [{ code, message: 'rejected' }];

const renderModal = (onAccepted = vi.fn()) =>
  render(
    <ReconcileTriggerModal
      isOpen
      onClose={vi.fn()}
      apiEndpoint="/vault/page/reconcile"
      defaultTargetPath="/a"
      onAccepted={onAccepted}
    />,
  );

afterEach(() => {
  cleanup();
  mocks.post.mockReset();
});

describe('ReconcileTriggerModal', () => {
  // A general user's acceptance carries no page count (requirement 8.4); the
  // modal must work from the acceptance alone.
  it('shows the accepted message and calls onAccepted when the response has only a reconcileId', async () => {
    mocks.post.mockResolvedValue({
      data: { ok: true, data: { status: 'accepted', reconcileId: 'run-1' } },
    });
    const onAccepted = vi.fn();

    renderModal(onAccepted);
    fireEvent.click(screen.getByTestId('reconcile-submit-button'));

    await waitFor(() =>
      expect(screen.getByTestId('reconcile-accepted-message')).toBeTruthy(),
    );
    expect(onAccepted).toHaveBeenCalledWith({ reconcileId: 'run-1' });
    expect(mocks.post).toHaveBeenCalledWith('/vault/page/reconcile', {
      targetType: 'page',
      targetPath: '/a',
    });
  });

  it.each([
    'user-concurrency-limit',
    'instruction-write-failed',
    'page-count-exceeds-user-limit',
  ])('shows the reason-specific message for a %s rejection', async (reason) => {
    mocks.post.mockRejectedValue(rejection(reason));

    renderModal();
    fireEvent.click(screen.getByTestId('reconcile-submit-button'));

    await waitFor(() =>
      expect(screen.getByTestId('reconcile-error-message').textContent).toBe(
        `growi-vault.reconcile.rejected.${reason}`,
      ),
    );
  });

  it.each([
    ['an error without a code (network failure)', new Error('network down')],
    ['no error details', []],
    ['an unknown code', rejection('something-else')],
    ['a prototype key as the code', rejection('toString')],
  ])('falls back to the generic message for %s', async (_label, failure) => {
    mocks.post.mockRejectedValue(failure);

    renderModal();
    fireEvent.click(screen.getByTestId('reconcile-submit-button'));

    await waitFor(() =>
      expect(screen.getByTestId('reconcile-error-message').textContent).toBe(
        'growi-vault.reconcile.rejected.request-failed',
      ),
    );
  });
});
